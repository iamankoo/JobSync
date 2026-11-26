/**
 * The sidebar's OUTREACH IMPORT ON/OFF switch. ON (default) = everything exactly as before. OFF = no new Connection from the Outreach Database (not even a
 * claim already queued, nor in the middle of a running cycle), drafting uses only manual Connections, nothing already imported is touched. The setting
 * is stored append-only in the Outreach State tab and enforced by the backend. In-memory sheets only; no real spreadsheet, Gmail or network.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/auth/session", () => ({ getSession: vi.fn() }));

import { getSession } from "@/lib/auth/session";
import { GET as getSwitch, PUT as putSwitch } from "@/app/api/outreach-import/route";
import { MEMBER_IDS, type MemberId } from "@/config/members";
import { createConnection, listConnections } from "@/lib/google-sheets/connections-service";
import { setSheetsClientForTesting } from "@/lib/google-sheets/client";
import { resetMembersCache } from "@/lib/google-sheets/members-service";
import { invalidateTableCache } from "@/lib/google-sheets/table";
import { loadNetworkFinderConfig } from "@/lib/network-finder/config";
import { runPendingDrafts, type PipelineDeps } from "@/lib/network-finder/pipeline";
import { loadOutreachConfig } from "@/lib/outreach/config";
import { runOutreachImport, type ImportDeps } from "@/lib/outreach/importer";
import { IMPORT_SWITCH_KEY, isOutreachImportedConnection, parseImportSwitch, readImportSwitch, writeImportSwitch } from "@/lib/outreach/import-switch";
import { importedConnectionsDraftable, setImportSwitchSheetForTesting } from "@/lib/outreach/import-switch-store";
import { realConnectionsPort, runOutreachCycle, type CycleDeps } from "@/lib/outreach/run";
import { STATE_TAB, TRACKING_TAB } from "@/lib/outreach/types";
import { createConnectionSchema } from "@/lib/validation/connections";
import { FakeSheets } from "../helpers/fake-sheets";
import { MockMailboxes } from "../helpers/network-finder-mocks";
import { manyContacts, masterGrid, newOutreachSpreadsheet } from "../helpers/outreach";

let prod: FakeSheets;
let outreach: ReturnType<typeof newOutreachSpreadsheet>;

beforeEach(async () => {
  prod = new FakeSheets().seedMembers();
  setSheetsClientForTesting(prod);
  resetMembersCache();
  invalidateTableCache();
  outreach = newOutreachSpreadsheet(masterGrid(manyContacts(12)));
  await outreach.sheet.ensureTabs();
});
afterEach(() => {
  setSheetsClientForTesting(null);
  setImportSwitchSheetForTesting(null);
});

const switchTo = (on: boolean, by: MemberId = "anni") => writeImportSwitch(outreach.sheet, on, by, new Date());
const cycle = (over: Partial<CycleDeps> = {}): CycleDeps => ({
  config: loadOutreachConfig({ OUTREACH_ENABLED: "true", OUTREACH_SPREADSHEET_ID: "x" } as unknown as NodeJS.ProcessEnv),
  sheet: outreach.sheet,
  connections: realConnectionsPort,
  ledger: async () => new Map(),
  connected: async () => [...MEMBER_IDS],
  now: () => new Date(),
  timezone: "Asia/Kolkata",
  // exactly what buildRealCycleDeps wires
  importSwitch: async () => (await readImportSwitch(outreach.sheet)).on,
  ...over,
});
const importDeps = (over: Partial<ImportDeps> = {}): ImportDeps => ({ sheet: outreach.sheet, connections: realConnectionsPort, now: () => new Date(), timezone: "Asia/Kolkata", dailyLimit: 200, perRun: 50, ...over });
const tracking = async () => (await outreach.sheet.readTracking()).records;
const imported = async () => (await listConnections()).filter(isOutreachImportedConnection);
const addManual = (name: string, i: number) =>
  createConnection(MEMBER_IDS[i % 3], createConnectionSchema.parse({ name, company: `Co${i}`, email: `${name.toLowerCase().replace(/\W/g, "")}${i}@man${i}.example.com`, roleCategory: "SDE", applyRole: "Software Engineer", status: "Not Connected" }));

describe("the stored setting", () => {
  it("no row at all = ON (the behaviour before the switch existed); an unrecognised value = OFF (fail closed)", () => {
    expect(parseImportSwitch(undefined)).toEqual({ on: true, updatedAt: null, updatedBy: null });
    expect(parseImportSwitch({ value: "off|lukky", at: "2026-11-26T10:00:00.000Z" })).toEqual({ on: false, updatedAt: "2026-11-26T10:00:00.000Z", updatedBy: "lukky" });
    expect(parseImportSwitch({ value: "on|rishii", at: "x" })).toMatchObject({ on: true, updatedAt: null, updatedBy: "rishii" });
    expect(parseImportSwitch({ value: "garbage", at: "" }).on).toBe(false);
  });

  it("is append-only: the latest row wins, and the value is read back after every change", async () => {
    expect((await readImportSwitch(outreach.sheet)).on).toBe(true);
    expect(await switchTo(false, "lukky")).toMatchObject({ on: false, updatedBy: "lukky" });
    expect(await switchTo(true, "rishii")).toMatchObject({ on: true, updatedBy: "rishii" });
    expect(await switchTo(false, "anni")).toMatchObject({ on: false, updatedBy: "anni" });
    const rows = outreach.fake.dataRows(STATE_TAB).filter((r) => r[0] === IMPORT_SWITCH_KEY);
    expect(rows.map((r) => r[1])).toEqual(["off|lukky", "on|rishii", "off|anni"]);
  });

  it("survives the lock housekeeping that deletes rows in the same tab (row numbers shifting cannot change it)", async () => {
    const t = Date.now();
    expect(await outreach.sheet.acquireLock(t - 10_000, 1_000)).toBe(true); // an expired lock row ABOVE the setting
    await switchTo(false);
    expect(await outreach.sheet.acquireLock(t, 60_000)).toBe(true); // the new holder deletes the expired row: rows shift up
    expect((await readImportSwitch(outreach.sheet)).on).toBe(false);
    await outreach.sheet.releaseLock(t);
    await switchTo(true);
    expect((await readImportSwitch(outreach.sheet)).on).toBe(true);
  });
});

describe("the runner cycle", () => {
  it("ON (never switched) imports exactly as before", async () => {
    const res = await runOutreachCycle(cycle());
    expect(res.import?.importedThisRun).toBeGreaterThan(0);
    expect((await imported()).length).toBe(res.import?.importedThisRun);
  });

  it("OFF: nothing is imported over repeated cycles, and the reason is reported", async () => {
    await switchTo(false);
    for (let i = 0; i < 3; i++) {
      const res = await runOutreachCycle(cycle());
      expect(res.ran).toBe(true);
      expect(res.import).toMatchObject({ importedThisRun: 0, stoppedBecause: "switched-off" });
      expect(res.import?.schedule?.reason).toMatch(/switched OFF/);
    }
    expect(await imported()).toHaveLength(0);
    expect((await tracking()).filter((r) => r.source === "outreach-database")).toHaveLength(0);
  });

  it("OFF does not stop manual Connections: they are still registered by the cycle", async () => {
    await switchTo(false);
    await addManual("Typed By Hand", 1);
    const res = await runOutreachCycle(cycle());
    expect(res.manual?.registered).toBe(1);
    expect(res.ran).toBe(true);
    expect((await tracking()).filter((r) => r.source === "manual")).toHaveLength(1);
  });

  it("switching OFF leaves already imported Connections exactly as they were", async () => {
    await runOutreachCycle(cycle());
    const before = JSON.stringify(prod.dataRows("Connections"));
    const trackingBefore = JSON.stringify((await tracking()).filter((r) => r.source === "outreach-database").map((r) => [r.contactId, r.connectionId, r.importStatus]));
    await switchTo(false);
    await runOutreachCycle(cycle());
    expect(JSON.stringify(prod.dataRows("Connections"))).toBe(before);
    expect(JSON.stringify((await tracking()).filter((r) => r.source === "outreach-database").map((r) => [r.contactId, r.connectionId, r.importStatus]))).toBe(trackingBefore);
  });

  it("switching ON again resumes importing without duplicating any Connection", async () => {
    const first = await runOutreachCycle(cycle({ config: { ...cycle().config, perRun: 4 } }));
    expect(first.import?.importedThisRun).toBe(4);
    await switchTo(false);
    await runOutreachCycle(cycle());
    await switchTo(true);
    const again = await runOutreachCycle(cycle());
    expect(again.import?.importedThisRun).toBe(8);
    const emails = (await imported()).map((c) => c.email?.toLowerCase());
    expect(emails).toHaveLength(12);
    expect(new Set(emails).size).toBe(12);
  });

  it("an unreadable switch counts as OFF for the import (fail closed)", async () => {
    const res = await runOutreachCycle(cycle({ importSwitch: async () => { throw new Error("429"); } }));
    expect(res.import).toMatchObject({ importedThisRun: 0, stoppedBecause: "switched-off" });
    expect(res.import?.schedule?.reason).toMatch(/could not be read/);
    expect(await imported()).toHaveLength(0);
  });
});

describe("the importer itself (switch re-checked right before every Connection is created)", () => {
  it("switched OFF in the middle of a run: the very next Connection is not created; the claim waits and is completed once, after ON", async () => {
    let calls = 0;
    const res = await runOutreachImport(importDeps({ perRun: 5, allowed: async () => ++calls <= 1 }));
    expect(res).toMatchObject({ importedThisRun: 1, stoppedBecause: "switched-off" });
    expect(await imported()).toHaveLength(1);
    const waiting = (await tracking()).filter((r) => r.importStatus === "importing");
    expect(waiting).toHaveLength(1); // the queued claim, untouched
    const again = await runOutreachImport(importDeps({ perRun: 5, allowed: async () => true }));
    expect(again.resumed).toBe(1);
    const emails = (await imported()).map((c) => c.email?.toLowerCase());
    expect(new Set(emails).size).toBe(emails.length);
    expect((await tracking()).filter((r) => r.contactId === waiting[0]!.contactId)).toHaveLength(1);
    expect((await tracking()).find((r) => r.contactId === waiting[0]!.contactId)?.importStatus).toBe("added");
  });

  it("a claim queued before OFF is never turned into a Connection while OFF", async () => {
    // a run that stopped right after writing its claim (e.g. killed), then the switch goes OFF
    await runOutreachImport(importDeps({ perRun: 1, allowed: async () => false }));
    expect((await tracking()).filter((r) => r.importStatus === "importing")).toHaveLength(1);
    await switchTo(false);
    for (let i = 0; i < 3; i++) await runOutreachCycle(cycle());
    expect(await imported()).toHaveLength(0);
    for (let i = 0; i < 2; i++) await runOutreachImport(importDeps({ staleClaimMs: 0, allowed: async () => (await readImportSwitch(outreach.sheet)).on }));
    expect(await imported()).toHaveLength(0);
  });

  it("a failing switch read stops the import (fail closed)", async () => {
    const res = await runOutreachImport(importDeps({ allowed: async () => { throw new Error("boom"); } }));
    expect(res).toMatchObject({ importedThisRun: 0, stoppedBecause: "switched-off" });
    expect(await imported()).toHaveLength(0);
  });

  it("without the switch (absent) the importer behaves exactly as before", async () => {
    const res = await runOutreachImport(importDeps({ perRun: 3 }));
    expect(res.importedThisRun).toBe(3);
  });
});

describe("drafting (runPendingDrafts, used by the outreach runner and the Network Finder cron)", () => {
  const NOW = new Date("2026-11-26T12:00:00.000Z");
  const T = "2026-11-26T06:00:00.000Z";
  const row = (id: string, member: string, name: string, email: string, notes = "") => {
    const r = Array(16).fill("");
    Object.assign(r, { 0: id, 1: member, 2: name, 3: "Acme", 8: notes, 9: "Not Connected", 10: T, 11: T, 12: email });
    return r as string[];
  };
  function draftDeps(importedDraftable?: () => Promise<boolean>) {
    const mail = new MockMailboxes();
    Object.assign(mail, { snapshot: async () => new Map(mail.rows.map((r) => [r.draftKey, { status: r.status }])) });
    const config = loadNetworkFinderConfig({ NETWORK_FINDER_ENABLED: "true" } as unknown as NodeJS.ProcessEnv);
    const deps = { config, drafts: mail, connections: { list: async () => listConnections() }, registry: { all: async () => [] }, runState: {}, now: () => NOW, ...(importedDraftable ? { importedDraftable } : {}) } as unknown as PipelineDeps;
    return { mail, deps };
  }
  beforeEach(() => {
    prod.rows("Connections").push(
      row("conn_imp1", "anni", "Imported One", "imp1@acme.example", "Source: Outreach Database c_1\nContact: full"),
      row("conn_man", "lukky", "Manual Form", "manual@acme.example"),
      row("conn_paste", "rishii", "Pasted Row", "pasted@acme.example"),
      row("conn_imp2", "rishii", "Imported Two", "imp2@acme.example", "Source: Outreach Database c_2"),
    );
    invalidateTableCache();
  });

  it("OFF: only manual Connections (form or pasted into the sheet) are drafted; imported ones are skipped and left unchanged", async () => {
    const before = JSON.stringify(prod.dataRows("Connections"));
    const { mail, deps } = draftDeps(async () => false);
    const r = await runPendingDrafts(deps, { limit: 10 });
    expect([...new Set(mail.drafts.map((d) => d.to))].sort()).toEqual(["manual@acme.example", "pasted@acme.example"]);
    for (const m of MEMBER_IDS) expect(mail.of(m)).toHaveLength(2);
    expect(r.remaining).toBe(0);
    expect(JSON.stringify(prod.dataRows("Connections"))).toBe(before);
  });

  it("ON: manual first, then the imported ones, exactly as before", async () => {
    const { mail, deps } = draftDeps(async () => true);
    await runPendingDrafts(deps, { limit: 2 });
    expect([...new Set(mail.drafts.map((d) => d.to))].sort()).toEqual(["manual@acme.example", "pasted@acme.example"]);
    await runPendingDrafts(deps, { limit: 2 });
    expect([...new Set(mail.drafts.map((d) => d.to))].sort()).toEqual(["imp1@acme.example", "imp2@acme.example", "manual@acme.example", "pasted@acme.example"]);
  });

  it("switched back ON: the imported Connections skipped while OFF are drafted (once each)", async () => {
    let on = false;
    const { mail, deps } = draftDeps(async () => on);
    await runPendingDrafts(deps, { limit: 10 });
    on = true;
    await runPendingDrafts(deps, { limit: 10 });
    await runPendingDrafts(deps, { limit: 10 });
    for (const m of MEMBER_IDS) expect(mail.of(m).map((d) => d.to).sort()).toEqual(["imp1@acme.example", "imp2@acme.example", "manual@acme.example", "pasted@acme.example"]);
  });

  it("an unreadable switch drafts manual Connections only (fail closed); no switch wired = unchanged behaviour", async () => {
    const failing = draftDeps(async () => { throw new Error("429"); });
    await runPendingDrafts(failing.deps, { limit: 10 });
    expect(failing.mail.drafts.some((d) => String(d.to).startsWith("imp"))).toBe(false);
    expect(failing.mail.drafts.length).toBe(6);
    const plain = draftDeps();
    await runPendingDrafts(plain.deps, { limit: 10 });
    expect(plain.mail.drafts.length).toBe(12);
  });

  it("the switch is not read at all when no imported Connection is waiting", async () => {
    const list = prod.rows("Connections");
    for (let i = list.length - 1; i >= 0; i--) if (list[i]![8]?.startsWith("Source: Outreach Database")) list.splice(i, 1);
    invalidateTableCache();
    const check = vi.fn(async () => false);
    const { mail, deps } = draftDeps(check);
    await runPendingDrafts(deps, { limit: 10 });
    expect(check).not.toHaveBeenCalled();
    expect(mail.drafts).toHaveLength(6); // the two manual Connections, for all three members
  });

  it("the real drafting check: no Outreach Database configured = true; configured = the stored value", async () => {
    expect(await importedConnectionsDraftable()).toBe(true);
    setImportSwitchSheetForTesting(outreach.sheet);
    expect(await importedConnectionsDraftable()).toBe(true);
    await switchTo(false);
    expect(await importedConnectionsDraftable()).toBe(false);
  });
});

describe("GET / PUT /api/outreach-import", () => {
  const as = (memberId: MemberId | null) => vi.mocked(getSession).mockResolvedValue(memberId ? { memberId, expiresAt: Math.floor(Date.now() / 1000) + 3600 } : null);
  const put = (body: unknown, headers: Record<string, string> = {}) =>
    new Request("http://localhost/api/outreach-import", { method: "PUT", headers: { "content-type": "application/json", host: "localhost", origin: "http://localhost", ...headers }, body: JSON.stringify(body) });
  const get = () => new Request("http://localhost/api/outreach-import", { method: "GET", headers: { host: "localhost" } });
  beforeEach(() => setImportSwitchSheetForTesting(outreach.sheet));

  it("a signed-in member reads ON by default, switches OFF and ON, and every answer is the stored (read-back) state", async () => {
    as("anni");
    expect((await (await getSwitch(get())).json()).data).toEqual({ on: true, updatedAt: null, updatedBy: null });
    const off = await putSwitch(put({ on: false }));
    expect(off.status).toBe(200);
    expect((await off.json()).data).toMatchObject({ on: false, updatedBy: "anni" });
    expect((await readImportSwitch(outreach.sheet)).on).toBe(false); // the runner sees it at once
    as("lukky");
    expect((await (await putSwitch(put({ on: true }))).json()).data).toMatchObject({ on: true, updatedBy: "lukky" });
    expect((await (await getSwitch(get())).json()).data).toMatchObject({ on: true, updatedBy: "lukky" });
  });

  it("rejects: no session (401), another origin (403), a bad body (400); nothing is stored", async () => {
    as(null);
    expect((await putSwitch(put({ on: false }))).status).toBe(401);
    expect((await getSwitch(get())).status).toBe(401);
    as("anni");
    expect((await putSwitch(put({ on: false }, { origin: "https://evil.example" }))).status).toBe(403);
    expect((await putSwitch(put({ on: "off" }))).status).toBe(400);
    expect((await putSwitch(put({ on: false, extra: 1 }))).status).toBe(400);
    expect(outreach.fake.dataRows(STATE_TAB).filter((r) => r[0] === IMPORT_SWITCH_KEY)).toHaveLength(0);
  });

  it("answers 503 when the Outreach Database is not configured on the server", async () => {
    setImportSwitchSheetForTesting(null);
    as("anni");
    const res = await getSwitch(get());
    expect(res.status).toBe(503);
    expect((await res.json()).error.code).toBe("outreach_not_configured");
  });
});

describe("nothing else changed", () => {
  it("the importer still marks every imported Connection with the note the switch recognises", async () => {
    await runOutreachImport(importDeps({ perRun: 2 }));
    const all = await listConnections();
    expect(all).toHaveLength(2);
    expect(all.every(isOutreachImportedConnection)).toBe(true);
    expect(outreach.fake.dataRows(TRACKING_TAB).filter((r) => r[0])).toHaveLength(2);
  });
});
