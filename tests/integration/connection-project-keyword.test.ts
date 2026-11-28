/**
 * Project Keywords on Connections end to end (in-memory sheets only): Add / Edit through the API, that no other edit erases it, old and
 * pasted rows, a sheet without the Q header, and the Outreach Database import. No production Sheets, Gmail or data.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/auth/session", () => ({ getSession: vi.fn() }));

import { getSession } from "@/lib/auth/session";
import { GET as listRoute, POST as createRoute } from "@/app/api/connections/route";
import { PUT as updateRoute } from "@/app/api/connections/[connectionId]/route";
import type { MemberId } from "@/config/members";
import { setSheetsClientForTesting } from "@/lib/google-sheets/client";
import { listConnections, updateConnection } from "@/lib/google-sheets/connections-service";
import { resetMembersCache } from "@/lib/google-sheets/members-service";
import { completePastedConnections } from "@/lib/google-sheets/pasted-connections";
import { invalidateTableCache } from "@/lib/google-sheets/table";
import { runOutreachImport, type ImportDeps } from "@/lib/outreach/importer";
import { registerManualConnections } from "@/lib/outreach/manual";
import { realConnectionsPort } from "@/lib/outreach/run";
import type { Connection } from "@/types/domain";
import { FakeSheets } from "../helpers/fake-sheets";
import { masterGrid, masterRow, newOutreachSpreadsheet } from "../helpers/outreach";

let sheets: FakeSheets;
const as = (m: MemberId | null) => vi.mocked(getSession).mockResolvedValue(m ? { memberId: m, expiresAt: 9_999_999_999 } : null);
const req = (method: string, data?: unknown) => new Request("http://localhost/api/connections", { method, headers: { "content-type": "application/json", host: "localhost", origin: "http://localhost" }, body: data === undefined ? undefined : JSON.stringify(data) });
const ctx = (connectionId: string) => ({ params: Promise.resolve({ connectionId }) });
const FORM = { name: "Priya Sharma", role: "Engineering Manager", email: "priya@acme.example", company: "Acme Corp", companyUrl: "acme.com", roleCategory: "AI/ML", applyRole: "Machine Learning Engineer" };
const T = "2026-11-01T10:00:00.000Z";
const rows = () => sheets.dataRows("Connections");
const Q = 16;

const add = async (body: Record<string, unknown>, m: MemberId = "anni") => {
  as(m);
  const res = await createRoute(req("POST", body));
  return { res, c: (await res.clone().json()).data as Connection };
};
const put = async (id: string, body: Record<string, unknown>, m: MemberId = "anni") => {
  as(m);
  const res = await updateRoute(req("PUT", body), ctx(id));
  return { res, body: await res.json() };
};

beforeEach(() => {
  sheets = new FakeSheets().seedMembers();
  setSheetsClientForTesting(sheets);
  resetMembersCache();
  invalidateTableCache();
});
afterEach(() => {
  setSheetsClientForTesting(null);
  vi.mocked(getSession).mockReset();
});

describe("Add Connection with Project Keywords", () => {
  it("saves it in column Q (header ProjectKeyword) and returns it", async () => {
    const { res, c } = await add({ ...FORM, projectKeyword: "Voice AI, RAG" });
    expect(res.status).toBe(201);
    expect(c.projectKeyword).toBe("Voice AI, RAG");
    expect(rows()[0][Q]).toBe("Voice AI, RAG");
    expect(sheets.rows("Connections")[0][Q]).toBe("ProjectKeyword");
    expect(rows()[0].slice(12, 16)).toEqual(["priya@acme.example", "https://acme.com/", "AI/ML", "Machine Learning Engineer"]);
    as("lukky");
    expect(((await (await listRoute(req("GET"))).json()).data as Connection[])[0].projectKeyword).toBe("Voice AI, RAG");
  });
  it("blank or omitted keyword is valid and leaves column Q empty", async () => {
    for (const body of [FORM, { ...FORM, projectKeyword: "" }, { ...FORM, projectKeyword: "   " }, { ...FORM, projectKeyword: null }]) {
      const { res, c } = await add(body);
      expect(res.status).toBe(201);
      expect(c.projectKeyword).toBeUndefined();
    }
    expect(rows().every((r) => r[Q] === "")).toBe(true);
  });
  it("accepts any free text, rejects more than 200 characters on the server", async () => {
    expect((await add({ ...FORM, projectKeyword: "Quantum Gardening, Voice AI" })).res.status).toBe(201);
    const { res } = await add({ ...FORM, projectKeyword: "x".repeat(201) });
    expect(res.status).toBe(400);
    expect(rows()).toHaveLength(1);
  });
});

describe("Edit Connection never erases the keyword", () => {
  let id: string;
  beforeEach(async () => {
    id = (await add({ ...FORM, projectKeyword: "Voice AI, RAG" })).c.connectionId;
  });
  it("editing other fields, with the keyword not sent, keeps it", async () => {
    for (const body of [{ company: "Acme Labs" }, { role: "CTO" }, { status: "Messaged" }, { email: "new@acme.example" }, { roleCategory: "SDE", applyRole: "Backend Engineer" }, { companyUrl: "" }]) {
      expect((await put(id, body)).res.status).toBe(200);
      expect(rows()[0][Q]).toBe("Voice AI, RAG");
    }
    expect(rows()[0][3]).toBe("Acme Labs");
  });
  it("the Edit form (which sends the loaded keyword back) keeps it; changing it saves the new text", async () => {
    expect((await put(id, { ...FORM, company: "Other Co", projectKeyword: "Voice AI, RAG" })).res.status).toBe(200);
    expect(rows()[0][Q]).toBe("Voice AI, RAG");
    const { body } = await put(id, { ...FORM, projectKeyword: "Backend Engineering, Python" });
    expect(body.data.projectKeyword).toBe("Backend Engineering, Python");
    expect(rows()[0][Q]).toBe("Backend Engineering, Python");
  });
  it("only an explicitly empty value clears it", async () => {
    expect((await put(id, { projectKeyword: "" })).res.status).toBe(200);
    expect(rows()[0][Q]).toBe("");
    expect((await listConnections())[0].projectKeyword).toBeUndefined();
  });
  it("the service-level status updates used by the runners keep it", async () => {
    await updateConnection("anni", id, { status: "Messaged" });
    expect(rows()[0][Q]).toBe("Voice AI, RAG");
    expect(rows()[0][9]).toBe("Messaged");
  });
  it("another member cannot edit it", async () => {
    const { res } = await put(id, { projectKeyword: "Hijack" }, "lukky");
    expect(res.status).toBe(403);
    expect(rows()[0][Q]).toBe("Voice AI, RAG");
  });
});

describe("existing Connections and sheets", () => {
  const HISTORICAL = ["conn_old1", "lukky", "Old Contact", "Globex", "Recruiter", "https://linkedin.com/in/old", "https://old.dev", "Old message", "Role: Data Engineer", "Reply", T, T];
  const SIXTEEN = [...HISTORICAL, "old@globex.example", "https://globex.com/", "Data", "Data Engineer"];

  it("rows with 12 cells and with 16 cells still list, without a keyword", async () => {
    sheets.rows("Connections").push(HISTORICAL, [...SIXTEEN.slice(0, 12).map((c, i) => (i === 0 ? "conn_old2" : c)), ...SIXTEEN.slice(12)]);
    const list = await listConnections();
    expect(list.map((c) => c.connectionId).sort()).toEqual(["conn_old1", "conn_old2"]);
    expect(list.every((c) => !("projectKeyword" in c))).toBe(true);
  });
  it("editing a historical row does not disturb any existing column and adds no keyword", async () => {
    sheets.rows("Connections").push([...SIXTEEN]);
    invalidateTableCache();
    as("lukky");
    expect((await updateRoute(req("PUT", { status: "Reply", company: "Globex Inc" }), ctx("conn_old1"))).status).toBe(200);
    const r = rows()[0];
    expect(r.slice(0, 3)).toEqual(["conn_old1", "lukky", "Old Contact"]);
    expect(r[3]).toBe("Globex Inc");
    expect(r.slice(4, 9)).toEqual(HISTORICAL.slice(4, 9)); // designation, profile links, message, notes
    expect(r.slice(12, 16)).toEqual(SIXTEEN.slice(12, 16));
    expect(r[Q]).toBe("");
  });
  it("a sheet whose header row has no Q yet still stores and reads the keyword (values are kept in column Q)", async () => {
    sheets.rows("Connections")[0].length = 16; // header A..P only
    invalidateTableCache();
    const { res, c } = await add({ ...FORM, projectKeyword: "RAG" });
    expect(res.status).toBe(201);
    expect(c.projectKeyword).toBe("RAG");
    expect(rows()[0][Q]).toBe("RAG");
    expect((await listConnections())[0].projectKeyword).toBe("RAG");
    expect((await put(c.connectionId, { company: "Acme 2" })).res.status).toBe(200);
    expect(rows()[0][Q]).toBe("RAG");
  });
});

describe("bulk pasted rows", () => {
  const row = (over: Record<number, string> = {}) => Object.assign(Array(17).fill(""), over) as string[];
  const NOW = new Date("2026-11-24T17:40:00.000Z");

  it("an e-mail-only pasted row with a keyword typed in column Q is completed and keeps the keyword", async () => {
    sheets.rows("Connections").push(row({ 0: "conn_a", 1: "lukky", 2: "Existing", 9: "Not Connected", 10: T, 11: T, 12: "one@acme.example" }), row({ 12: "priya.sharma@zeta.example", [Q]: "Voice AI, RAG" }), row({ 12: "hr@zeta.example" }));
    expect(await completePastedConnections({ now: NOW })).toEqual({ completed: 2, skipped: 0, byOwner: { lukky: 2 } });
    expect(rows()[1][Q]).toBe("Voice AI, RAG");
    expect(rows()[2][Q]).toBe("");
    expect(rows()[1][12]).toBe("priya.sharma@zeta.example");
    const list = await listConnections();
    expect(list.find((c) => c.email === "priya.sharma@zeta.example")?.projectKeyword).toBe("Voice AI, RAG");
    expect(list.find((c) => c.email === "hr@zeta.example")?.projectKeyword).toBeUndefined();
  });
  it("pasted rows of only 13-16 cells (no Q) are completed exactly as before", async () => {
    sheets.rows("Connections").push(row({ 0: "conn_a", 1: "anni", 2: "A", 9: "Not Connected", 10: T, 11: T, 12: "a@acme.example" }), Object.assign(Array(13).fill(""), { 12: "plain@zeta.example" }) as string[]);
    expect((await completePastedConnections({ now: NOW })).completed).toBe(1);
    expect((await listConnections()).map((c) => c.email).sort()).toEqual(["a@acme.example", "plain@zeta.example"]);
  });
  it("the manual-connection registration of a pasted row is unaffected by the keyword", async () => {
    sheets.rows("Connections").push(row({ 0: "conn_k", 1: "anni", 2: "Kay", 3: "Kco", 9: "Not Connected", 10: T, 11: T, 12: "kay@kco.example", [Q]: "Voice AI" }));
    const tracked: unknown[] = [];
    const out = await registerManualConnections({
      sheet: { readTracking: async () => ({ records: [], nextRow: 2 }), appendTracking: async (r: unknown) => (tracked.push(r), r as never) } as never,
      connections: { listFresh: async () => listConnections() },
      now: () => NOW,
      since: "",
    });
    expect(out).toEqual({ registered: 1, alreadyTracked: 0, skipped: 0 });
    expect(tracked).toHaveLength(1);
  });
});

describe("Outreach Database import", () => {
  const clock = new Date("2026-11-05T05:00:00.000Z");
  const deps = (outreach: ReturnType<typeof newOutreachSpreadsheet>): ImportDeps => ({ sheet: outreach.sheet, connections: realConnectionsPort, now: () => clock, timezone: "Asia/Kolkata", dailyLimit: 200, perRun: 50 });
  const grid = (withColumn: boolean) => {
    const g = masterGrid([masterRow({ PersonEmail: "dev@zeta.example", PersonName: "Dev Patel", CompanyName: "Zeta" }), masterRow({ PersonEmail: "ana@kappa.example", PersonName: "Ana Ray", CompanyName: "Kappa" })]);
    return withColumn ? g.map((r, i) => [...r, i === 0 ? "ProjectKeyword" : i === 1 ? "Voice AI, RAG" : ""]) : g;
  };
  it("imports the master's ProjectKeyword into the new Connection (empty cells stay empty)", async () => {
    const outreach = newOutreachSpreadsheet(grid(true));
    await outreach.sheet.ensureTabs();
    const r = await runOutreachImport(deps(outreach));
    expect(r.importedThisRun).toBe(2);
    const byEmail = Object.fromEntries(rows().map((x) => [x[12], x[Q]]));
    expect(byEmail).toEqual({ "dev@zeta.example": "Voice AI, RAG", "ana@kappa.example": "" });
    expect(rows().every((x) => x[14] === "SDE" && x[15] === "Software Engineer")).toBe(true); // role mapping unchanged
  });
  it("a master without the column imports exactly as before", async () => {
    const outreach = newOutreachSpreadsheet(grid(false));
    await outreach.sheet.ensureTabs();
    expect((await runOutreachImport(deps(outreach))).importedThisRun).toBe(2);
    expect(rows().map((x) => x[Q])).toEqual(["", ""]);
  });
});
