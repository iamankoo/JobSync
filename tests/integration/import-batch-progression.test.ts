/**
 * Manual-only sending: the importer must never wait for a batch to be SENT. A batch is finished once it is drafted (ready for the member to review and send in
 * Gmail) or stopped (review / blocked / failed). Import limits, batch size, ordering and the 8-hour safeguard are unchanged. In-memory sheets; nothing real is contacted.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MEMBER_IDS } from "@/config/members";
import { setSheetsClientForTesting } from "@/lib/google-sheets/client";
import { resetMembersCache } from "@/lib/google-sheets/members-service";
import { invalidateTableCache } from "@/lib/google-sheets/table";
import { loadOutreachConfig } from "@/lib/outreach/config";
import { BATCH_MAX_WAIT_MS, batchItemDone, decideImport, type ImportScheduleConfig } from "@/lib/outreach/import-schedule";
import { realConnectionsPort, runOutreachCycle, type CycleDeps } from "@/lib/outreach/run";
import { emptyDrafts, emptySendFields, TRACKING_TAB, type TrackingRecord } from "@/lib/outreach/types";
import { FakeSheets } from "../helpers/fake-sheets";
import { manyContacts, masterGrid, newOutreachSpreadsheet } from "../helpers/outreach";

const TZ = "Asia/Kolkata";
const cfg: ImportScheduleConfig = { importsFrom: "", dayStart: "00:15", batchSize: 50, dailyLimit: 200 };
let n = 0;
const rec = (claimedAt: string, over: Partial<TrackingRecord> = {}): TrackingRecord => ({
  row: ++n, contactId: `c${n}`, email: `p${n}@x.example.com`, source: "outreach-database", importStatus: "added", connectionId: `conn${n}`, ownerMemberId: "anni", importDay: "",
  claimedAt, addedAt: claimedAt, attempts: 1, segment: "person-and-company", targetRole: "", roleBasis: "", processing: "awaiting", drafts: emptyDrafts(), reviewReason: "",
  ...emptySendFields(), sentAt: "", lastError: "", updatedAt: claimedAt, ...over,
});
const many = (k: number, at: string, over: Partial<TrackingRecord> = {}) => Array.from({ length: k }, () => rec(at, over));

describe("decideImport with manual-only sending", () => {
  const now = new Date("2026-11-16T02:00:00Z"); // 07:30 IST
  const at = "2026-11-15T19:00:00.000Z"; // inside today's window

  it("a drafted Connection (sendStatus still 'disabled', nothing sent) is finished: the next batch of 50 is allowed", () => {
    const drafted = many(50, at, { processing: "drafted", sendStatus: "disabled" });
    expect(drafted.every((r) => batchItemDone(r, now.getTime()))).toBe(true);
    expect(decideImport(drafted, now, TZ, cfg)).toMatchObject({ allowed: true, take: 50, batch: 2 });
  });

  it("a batch that is still being drafted holds the next batch back (the draft step, not sending, is what is awaited)", () => {
    const d = decideImport([...many(45, at, { processing: "drafted" }), ...many(5, at, { processing: "drafting" })], now, TZ, cfg);
    expect(d).toMatchObject({ allowed: false, reason: expect.stringMatching(/5 Connections are still being drafted/) });
    expect(decideImport([...many(49, at, { processing: "drafted" }), rec(at, { processing: "awaiting" })], now, TZ, cfg).allowed).toBe(false);
  });

  it("stopped Connections (review / blocked / failed / import_failed / linked) never hold the queue; the 8 h safeguard is unchanged", () => {
    const stopped = [...many(10, at, { processing: "needs_review" }), ...many(10, at, { processing: "failed" }), ...many(10, at, { sendStatus: "blocked" }), ...many(10, at, { importStatus: "import_failed" }), ...many(10, at, { lastError: "linked-existing" })];
    expect(decideImport(stopped, now, TZ, cfg).allowed).toBe(true);
    const old = new Date(now.getTime() - BATCH_MAX_WAIT_MS).toISOString();
    expect(decideImport([...many(49, old, { processing: "drafted" }), rec(old, { processing: "drafting" })], now, TZ, cfg)).toMatchObject({ allowed: true, take: 50 });
  });

  it("limits and ordering are unchanged: 200 per day, batches of 50, a partly filled batch is completed first, the pause still applies", () => {
    const four = many(200, at, { processing: "drafted" });
    expect(decideImport(four, now, TZ, cfg)).toMatchObject({ allowed: false, reason: expect.stringMatching(/200 imports are done/) });
    expect(decideImport(many(30, at, { processing: "drafted" }), now, TZ, cfg)).toMatchObject({ allowed: true, take: 20, batch: 1 });
    expect(decideImport(many(50, at, { processing: "drafted" }), now, TZ, { ...cfg, importsFrom: "2026-12-01T00:00:00.000Z" })).toMatchObject({ allowed: false, reason: expect.stringMatching(/paused/) });
    const half = decideImport(many(150, at, { processing: "drafted" }), now, TZ, cfg);
    expect(half).toMatchObject({ allowed: true, take: 50, batch: 4 });
  });
});

describe("through the real cron cycle: batch 2 follows once batch 1 is drafted, with nothing sent", () => {
  let prod: FakeSheets;
  let outreach: ReturnType<typeof newOutreachSpreadsheet>;
  let clock = new Date("2026-11-16T02:00:00.000Z");

  beforeEach(async () => {
    clock = new Date("2026-11-16T02:00:00.000Z");
    prod = new FakeSheets().seedMembers();
    setSheetsClientForTesting(prod);
    resetMembersCache();
    invalidateTableCache();
    outreach = newOutreachSpreadsheet(masterGrid(manyContacts(12)));
    await outreach.sheet.ensureTabs();
  });
  afterEach(() => setSheetsClientForTesting(null));

  const cycle = (over: Partial<CycleDeps> = {}): CycleDeps => ({
    config: { ...loadOutreachConfig({ OUTREACH_ENABLED: "true", OUTREACH_SPREADSHEET_ID: "x", OUTREACH_IMPORT_BATCH: "5", OUTREACH_IMPORT_PER_RUN: "5", OUTREACH_DAILY_LIMIT: "10" } as unknown as NodeJS.ProcessEnv) },
    sheet: outreach.sheet,
    connections: realConnectionsPort,
    ledger: async () => new Map(),
    connected: async () => [...MEMBER_IDS],
    now: () => clock,
    timezone: TZ,
    ...over,
  });
  const imported = () => outreach.fake.dataRows(TRACKING_TAB).filter((r) => r[0] && r[2] === "outreach-database" && r[3] === "added").length;
  /** What the draft step does when it has created all three members' drafts: the Connection becomes "drafted". */
  async function markAllDrafted() {
    const { records } = await outreach.sheet.readTracking();
    for (const r of records) if (r.processing === "awaiting") await outreach.sheet.updateTracking({ ...r, processing: "drafted" });
  }

  it("batch 1 (5) is imported; batch 2 waits while batch 1 is not drafted; once drafted (NOT sent) batch 2 follows; the daily limit of 10 then holds", async () => {
    const first = await runOutreachCycle(cycle());
    expect(first.import?.importedThisRun).toBe(5);
    expect(imported()).toBe(5);

    const waiting = await runOutreachCycle(cycle());
    expect(waiting.import?.importedThisRun).toBe(0);
    expect(waiting.import?.schedule).toMatchObject({ reason: expect.stringMatching(/5 Connections are still being drafted/) });
    expect(imported()).toBe(5);

    await markAllDrafted(); // drafted, ready for manual review in Gmail; sendStatus stays "disabled", nothing is ever sent
    const second = await runOutreachCycle(cycle());
    expect(second.send).toMatchObject({ status: "disabled", sent: 0 });
    expect(second.import?.importedThisRun).toBe(5);
    expect(imported()).toBe(10);

    await markAllDrafted();
    const third = await runOutreachCycle(cycle());
    expect(third.import?.importedThisRun).toBe(0); // the daily limit (10) is unchanged
    expect(third.import?.schedule).toMatchObject({ reason: expect.stringMatching(/10 imports are done/) });
    const rows = outreach.fake.dataRows(TRACKING_TAB).filter((r) => r[0]);
    expect(rows).toHaveLength(10);
    expect(new Set(rows.map((r) => r[1])).size).toBe(10); // no contact imported twice
  });
});
