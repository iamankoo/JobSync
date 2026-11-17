/**
 * MANUAL FIRST: Connections added by hand (in the app, or pasted into the Connections sheet) are registered and drafted before JobSync goes to the big Outreach
 * Database. The import is held back while any of them is still waiting for its drafts, and resumes by itself afterwards. In-memory sheets; nothing real is contacted.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MEMBER_IDS } from "@/config/members";
import { createConnection } from "@/lib/google-sheets/connections-service";
import { setSheetsClientForTesting } from "@/lib/google-sheets/client";
import { resetMembersCache } from "@/lib/google-sheets/members-service";
import { invalidateTableCache } from "@/lib/google-sheets/table";
import { loadOutreachConfig } from "@/lib/outreach/config";
import { MANUAL_FIRST_MAX_WAIT_MS, manualBacklog } from "@/lib/outreach/import-schedule";
import { realConnectionsPort, runOutreachCycle, type CycleDeps } from "@/lib/outreach/run";
import { emptyDrafts, emptySendFields, TRACKING_TAB, type TrackingRecord } from "@/lib/outreach/types";
import { createConnectionSchema } from "@/lib/validation/connections";
import { FakeSheets } from "../helpers/fake-sheets";
import { manyContacts, masterGrid, newOutreachSpreadsheet } from "../helpers/outreach";

let prod: FakeSheets;
let outreach: ReturnType<typeof newOutreachSpreadsheet>;
const realClock = () => new Date();

beforeEach(async () => {
  prod = new FakeSheets().seedMembers();
  setSheetsClientForTesting(prod);
  resetMembersCache();
  invalidateTableCache();
  outreach = newOutreachSpreadsheet(masterGrid(manyContacts(12)));
  await outreach.sheet.ensureTabs();
});
afterEach(() => setSheetsClientForTesting(null));

const cycle = (over: Partial<CycleDeps> = {}): CycleDeps => ({
  config: loadOutreachConfig({ OUTREACH_ENABLED: "true", OUTREACH_SPREADSHEET_ID: "x" } as unknown as NodeJS.ProcessEnv),
  sheet: outreach.sheet,
  connections: realConnectionsPort,
  ledger: async () => new Map(),
  connected: async () => [...MEMBER_IDS],
  now: realClock,
  timezone: "Asia/Kolkata",
  ...over,
});
const addManual = (name: string, i: number) =>
  createConnection(MEMBER_IDS[i % 3], createConnectionSchema.parse({ name, company: `Co${i}`, email: `${name.toLowerCase().replace(/\W/g, "")}${i}@man${i}.example.com`, roleCategory: "SDE", applyRole: "Software Engineer", status: "Not Connected" }));
const rows = async () => (await outreach.sheet.readTracking()).records;
const bySource = async (s: string) => (await rows()).filter((r) => r.source === s);
/** What the draft step does once all three members' drafts exist. */
async function markManual(processing: TrackingRecord["processing"], over: Partial<TrackingRecord> = {}) {
  for (const r of await bySource("manual")) await outreach.sheet.updateTracking({ ...r, processing, ...over });
}

describe("the Outreach Database import waits for manual Connections", () => {
  it("a manual Connection is registered first; while it waits for its drafts nothing is imported from the Outreach Database", async () => {
    await addManual("Pasted One", 1);
    await addManual("Pasted Two", 2);
    const res = await runOutreachCycle(cycle());
    expect(res.manual?.registered).toBe(2);
    expect(res.import).toMatchObject({ importedThisRun: 0, stoppedBecause: "manual-first" });
    expect(res.import?.schedule?.reason).toMatch(/2 manual Connection\(s\) are still being drafted/);
    expect((await bySource("outreach-database")).length).toBe(0);
    // repeated cycles change nothing while they are still waiting
    for (let i = 0; i < 2; i++) await runOutreachCycle(cycle());
    expect((await bySource("outreach-database")).length).toBe(0);
  });

  it("once the manual Connections are drafted, the import starts by itself, in the very next cycle", async () => {
    await addManual("Pasted One", 1);
    await runOutreachCycle(cycle());
    expect((await bySource("outreach-database")).length).toBe(0);
    await markManual("drafted");
    const res = await runOutreachCycle(cycle());
    expect(res.import?.importedThisRun).toBeGreaterThan(0);
    expect((await bySource("outreach-database")).length).toBeGreaterThan(0);
  });

  it("a manual Connection added later holds the import again until it is drafted", async () => {
    await addManual("First", 1);
    await runOutreachCycle(cycle());
    await markManual("drafted");
    await runOutreachCycle(cycle());
    const imported = (await bySource("outreach-database")).length;
    expect(imported).toBeGreaterThan(0);
    await addManual("Second", 2);
    const res = await runOutreachCycle(cycle());
    expect(res.import?.stoppedBecause).toBe("manual-first");
    expect((await bySource("outreach-database")).length).toBe(imported);
  });

  it("a manual Connection stopped for review or failed does not hold the import back", async () => {
    await addManual("Needs Review", 1);
    await runOutreachCycle(cycle());
    await markManual("needs_review");
    expect((await runOutreachCycle(cycle())).import?.importedThisRun).toBeGreaterThan(0);
  });

  it("with no manual Connections at all the import behaves exactly as before", async () => {
    const res = await runOutreachCycle(cycle());
    expect(res.import?.stoppedBecause).not.toBe("manual-first");
    expect(res.import?.importedThisRun).toBeGreaterThan(0);
  });

  it("a stuck manual Connection stops holding the import after 24 hours", async () => {
    await addManual("Stuck", 1);
    await runOutreachCycle(cycle());
    await markManual("drafting", { claimedAt: new Date(Date.now() - MANUAL_FIRST_MAX_WAIT_MS - 60_000).toISOString() });
    expect((await runOutreachCycle(cycle())).import?.importedThisRun).toBeGreaterThan(0);
  });
});

describe("manualBacklog (pure)", () => {
  const T = Date.parse("2026-11-17T12:00:00.000Z");
  const rec = (over: Partial<TrackingRecord>): TrackingRecord => ({
    row: 1, contactId: "c", email: "a@b.example.com", source: "manual", importStatus: "added", connectionId: "x", ownerMemberId: "anni", importDay: "",
    claimedAt: new Date(T - 3_600_000).toISOString(), addedAt: "", attempts: 0, segment: "neither", targetRole: "", roleBasis: "", processing: "awaiting",
    drafts: emptyDrafts(), reviewReason: "", ...emptySendFields(), sentAt: "", lastError: "", updatedAt: "", ...over,
  });
  it("counts only manual rows that are still awaiting / drafting and not older than 24 h", () => {
    const rows = [
      rec({ processing: "awaiting" }), rec({ processing: "drafting" }),
      rec({ processing: "drafted" }), rec({ processing: "needs_review" }), rec({ processing: "failed" }), rec({ processing: "sent" }),
      rec({ source: "outreach-database", processing: "awaiting" }), rec({ source: "existing-draft", processing: "awaiting" }),
      rec({ processing: "awaiting", claimedAt: new Date(T - MANUAL_FIRST_MAX_WAIT_MS - 1).toISOString() }),
      rec({ processing: "awaiting", importStatus: "import_failed" }),
    ];
    expect(manualBacklog(rows, T)).toBe(2);
  });
});

describe("tracking rows are untouched by the gate", () => {
  it("skipping the import writes nothing to the Outreach Database tracking tab beyond the manual registrations", async () => {
    await addManual("Pasted One", 1);
    await runOutreachCycle(cycle());
    expect(outreach.fake.dataRows(TRACKING_TAB).filter((t) => t[0]).length).toBe(1);
  });
});
