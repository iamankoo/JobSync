/**
 * Rows pasted straight into the Connections sheet with only an e-mail (no ConnectionID, owner, name, status or timestamps) are completed into ordinary manual
 * Connections, so they are registered and drafted with manual-first priority. Only empty cells are filled; nothing a member typed is replaced. In-memory sheet.
 */
import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { setSheetsClientForTesting } from "@/lib/google-sheets/client";
import { listConnections } from "@/lib/google-sheets/connections-service";
import { completePastedConnections, nameFromEmail } from "@/lib/google-sheets/pasted-connections";
import { setTableCacheTtlForTesting } from "@/lib/google-sheets/table";
import { loadNetworkFinderConfig } from "@/lib/network-finder/config";
import { runPendingDrafts, type PipelineDeps } from "@/lib/network-finder/pipeline";
import { registerManualConnections } from "@/lib/outreach/manual";
import { FakeSheets } from "../helpers/fake-sheets";
import { masterGrid, newOutreachSpreadsheet } from "../helpers/outreach";
import { MockMailboxes } from "../helpers/network-finder-mocks";

let fake: FakeSheets;
let writes: string[][];
const NOW = new Date("2026-11-24T17:40:00.000Z");
const T = "2026-11-24T12:00:00.000Z";

/** A complete Connection row (A..P). */
const full = (id: string, member: string, name: string, email: string, over: Partial<Record<number, string>> = {}) => {
  const r = Array(16).fill("");
  Object.assign(r, { 0: id, 1: member, 2: name, 3: "Acme", 9: "Not Connected", 10: T, 11: T, 12: email, ...over });
  return r as string[];
};
/** A pasted row: only the e-mail column (M) filled. */
const pasted = (email: string, over: Partial<Record<number, string>> = {}) => {
  const r = Array(16).fill("");
  Object.assign(r, { 12: email, ...over });
  return r as string[];
};
const rows = () => fake.dataRows("Connections");

beforeEach(() => {
  fake = new FakeSheets().seedMembers();
  writes = [];
  setSheetsClientForTesting({
    getValues: (r) => fake.getValues(r),
    appendValues: (r, v) => fake.appendValues(r, v),
    updateValues: async (r, v) => { writes.push([r]); return fake.updateValues(r, v); },
    deleteRows: (t, x) => fake.deleteRows(t, x),
  });
  setTableCacheTtlForTesting(60_000);
});
afterEach(() => {
  setSheetsClientForTesting(null);
  setTableCacheTtlForTesting(null);
});

describe("completing pasted e-mail-only rows", () => {
  it("rows below Lukky's Connections become Lukky's manual Connections: new unique ID, owner, name, Not Connected, timestamps now; nothing else is guessed", async () => {
    fake.rows("Connections").push(full("conn_a", "lukky", "Existing One", "one@acme.example"), pasted("priya.sharma@zeta.example"), pasted("hr@zeta.example"), pasted("jsmith@zeta.example"));
    const r = await completePastedConnections({ now: NOW });
    expect(r).toEqual({ completed: 3, skipped: 0, byOwner: { lukky: 3 } });
    const out = rows().slice(1);
    expect(new Set(out.map((x) => x[0])).size).toBe(3);
    expect(out.every((x) => /^conn_[0-9a-f-]{36}$/.test(x[0]) && x[1] === "lukky" && x[9] === "Not Connected" && x[10] === NOW.toISOString() && x[11] === NOW.toISOString())).toBe(true);
    expect(out.map((x) => x[2])).toEqual(["Priya Sharma", "Hiring Team", "Hiring Team"]); // first.last only; generic or unclear addresses use the usual fallback
    expect(out.every((x) => x[3] === "" && x[4] === "" && x[8] === "" && x[14] === "" && x[15] === "")).toBe(true); // company, role, notes, role to apply are never invented
    expect(rows()[0]).toEqual(full("conn_a", "lukky", "Existing One", "one@acme.example")); // the existing row is untouched
    const parsed = await listConnections();
    expect(parsed).toHaveLength(4); // all four now parse as real Connections
  });

  it("a row keeps everything the member typed: only EMPTY cells are filled, an own MemberID is kept", async () => {
    fake.rows("Connections").push(full("conn_a", "anni", "A", "a@acme.example"), pasted("m@zeta.example", { 1: "rishii", 2: "Mina Typed", 3: "Typed Co", 14: "SDE", 15: "Software Engineer" }));
    await completePastedConnections({ now: NOW });
    const r = rows()[1];
    expect(r.slice(1, 4)).toEqual(["rishii", "Mina Typed", "Typed Co"]);
    expect(r[14]).toBe("SDE");
    expect(r[15]).toBe("Software Engineer");
    expect(r[12]).toBe("m@zeta.example");
    expect(r[0]).toMatch(/^conn_/);
  });

  it("rows that already have a ConnectionID are never touched (even if a name is missing), and rows without a valid e-mail are ignored", async () => {
    fake.rows("Connections").push(full("conn_a", "lukky", "A", "a@acme.example"), full("conn_noname", "lukky", "", "n@acme.example"), pasted("not-an-email"), pasted(""), pasted("   "));
    const before = JSON.stringify(rows());
    expect(await completePastedConnections({ now: NOW })).toEqual({ completed: 0, skipped: 0, byOwner: {} });
    expect(JSON.stringify(rows())).toBe(before);
    expect(writes).toHaveLength(0);
  });

  it("a row whose owner cannot be told (nothing valid above it) or whose status/timestamp is invalid is left for a person and reported as skipped", async () => {
    fake.rows("Connections").push(pasted("first@zeta.example"), full("conn_a", "lukky", "A", "a@acme.example"), pasted("badstatus@zeta.example", { 9: "Maybe" }), pasted("badtime@zeta.example", { 10: "yesterday" }), pasted("good@zeta.example"));
    const r = await completePastedConnections({ now: NOW });
    expect(r).toEqual({ completed: 1, skipped: 3, byOwner: { lukky: 1 } });
    expect(rows()[0][0]).toBe(""); // first row: no owner above it
    expect(rows()[2][0]).toBe("");
    expect(rows()[3][0]).toBe("");
    expect(rows()[4][0]).toMatch(/^conn_/);
  });

  it("it is idempotent: a second call finds nothing to do and writes nothing", async () => {
    fake.rows("Connections").push(full("conn_a", "lukky", "A", "a@acme.example"), pasted("x@zeta.example"), pasted("y@zeta.example"));
    await completePastedConnections({ now: NOW });
    writes.length = 0;
    const snapshot = JSON.stringify(rows());
    expect(await completePastedConnections({ now: NOW })).toEqual({ completed: 0, skipped: 0, byOwner: {} });
    expect(writes).toHaveLength(0);
    expect(JSON.stringify(rows())).toBe(snapshot);
  });

  it("at most 25 rows per call; the rest follow on the next call, none is lost", async () => {
    fake.rows("Connections").push(full("conn_a", "lukky", "A", "a@acme.example"), ...Array.from({ length: 60 }, (_, i) => pasted(`p${i}@zeta.example`)));
    expect((await completePastedConnections({ now: NOW })).completed).toBe(25);
    expect((await completePastedConnections({ now: NOW })).completed).toBe(25);
    expect((await completePastedConnections({ now: NOW })).completed).toBe(10);
    expect(rows().filter((r) => r[0]).length).toBe(61);
    expect(new Set(rows().map((r) => r[0])).size).toBe(61);
  });

  it("each pasted block takes the owner of the Connection just above it", async () => {
    fake.rows("Connections").push(full("conn_a", "lukky", "A", "a@acme.example"), pasted("l1@zeta.example"), full("conn_b", "rishii", "B", "b@acme.example"), pasted("r1@zeta.example"), pasted("r2@zeta.example"));
    const r = await completePastedConnections({ now: NOW });
    expect(r.byOwner).toEqual({ lukky: 1, rishii: 2 });
    expect(rows().map((x) => x[1])).toEqual(["lukky", "lukky", "rishii", "rishii", "rishii"]);
  });

  it("the next read sees them at once (the Connections cache is dropped)", async () => {
    fake.rows("Connections").push(full("conn_a", "lukky", "A", "a@acme.example"), pasted("z@zeta.example"));
    expect(await listConnections()).toHaveLength(1);
    await completePastedConnections({ now: NOW });
    expect(await listConnections()).toHaveLength(2);
  });
});

describe("after completion they are ordinary manual Connections with priority", () => {
  it("they are registered as manual and drafted for all three members, ahead of imported Connections", async () => {
    const imported = full("conn_imp", "anni", "Imported", "imp@acme.example", { 8: "Source: Outreach Database c_1", 10: "2026-11-01T00:00:00.000Z", 11: "2026-11-01T00:00:00.000Z" });
    fake.rows("Connections").push(imported, full("conn_a", "lukky", "A", "a@acme.example", { 10: "2026-11-20T00:00:00.000Z" }), pasted("kim.lee@zeta.example"));
    await completePastedConnections({ now: new Date("2026-11-24T09:00:00.000Z") });

    const out = newOutreachSpreadsheet(masterGrid([]));
    const reg = await registerManualConnections({ sheet: out.sheet, connections: { listFresh: async () => listConnections() }, now: () => NOW });
    expect(reg.registered).toBeGreaterThanOrEqual(2); // the existing manual one and the completed pasted one (in production the imported one already has its own tracking row)
    const tracking = (await out.sheet.readTracking()).records;
    expect(tracking.filter((t) => ["a@acme.example", "kim.lee@zeta.example"].includes(t.email)).map((t) => t.source)).toEqual(["manual", "manual"]);

    const mail = new MockMailboxes();
    Object.assign(mail, { snapshot: async () => new Map(mail.rows.map((r) => [r.draftKey, { status: r.status }])) });
    const config = loadNetworkFinderConfig({ NETWORK_FINDER_ENABLED: "true" } as unknown as NodeJS.ProcessEnv);
    const deps = { config, drafts: mail, connections: { list: async () => listConnections() }, registry: { all: async () => [] }, runState: {}, now: () => NOW } as unknown as PipelineDeps;
    await runPendingDrafts(deps, { limit: 2 });
    const first = [...new Set(mail.drafts.map((d) => String(d.to)))].sort();
    expect(first).toEqual(["a@acme.example", "kim.lee@zeta.example"]); // both manual Connections come before the imported one
    for (const m of ["anni", "lukky", "rishii"] as const) expect(mail.of(m)).toHaveLength(2);
    await runPendingDrafts(deps, { limit: 2 });
    expect(mail.drafts.some((d) => d.to === "imp@acme.example")).toBe(true); // the import follows
  });
});

describe("name from an e-mail address", () => {
  it("uses first.last style addresses only; everything else gets the usual fallback", () => {
    expect(nameFromEmail("priya.sharma@x.com")).toBe("Priya Sharma");
    expect(nameFromEmail("Rahul_Verma@x.com")).toBe("Rahul Verma");
    expect(nameFromEmail("anna-maria-lopez@x.com")).toBe("Anna Maria Lopez");
    for (const e of ["hr@x.com", "careers@x.com", "info@x.com", "jsmith@x.com", "priya@x.com", "a.b@x.com", "john.smith2@x.com", "team.hr@x.com", "a.b.c.d@x.com"]) expect(nameFromEmail(e), e).toBe("Hiring Team");
  });
});

describe("wiring", () => {
  it("the Outreach cycle completes pasted rows BEFORE registering manual Connections, and only through the real completion function", () => {
    const run = fs.readFileSync(path.resolve(__dirname, "..", "..", "src/lib/outreach/run.ts"), "utf8");
    expect(run.indexOf("deps.completePasted!()")).toBeGreaterThan(0);
    expect(run.indexOf("deps.completePasted!()")).toBeLessThan(run.indexOf("registerManualConnections({ sheet: deps.sheet"));
    expect(run).toContain("completePasted: () => completePastedConnections()");
  });

  it("it never sends anything: the module only reads and updates the Connections tab", () => {
    const src = fs.readFileSync(path.resolve(__dirname, "..", "..", "src/lib/google-sheets/pasted-connections.ts"), "utf8");
    expect(src).not.toMatch(/gmail|sendDraft|notify|fetch\(/i);
    expect(src.match(/updateValues\(/g)).toHaveLength(1);
    expect(src).not.toMatch(/appendValues|deleteRows/);
  });
});
