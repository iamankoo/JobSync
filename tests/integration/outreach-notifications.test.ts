/**
 * ONE milestone notification: "100 new connections added" per 100 NEW unique Connections (manual + JobSync import; the 59 outage rows 10001-10059 included once
 * each), delivered to ALL THREE members' devices. No notification per 10 Connections, per draft or per e-mail. The count is read from the Connections sheet and is
 * independent of drafting, e-mail availability and role completeness. In-memory sheets and a recording push sender; nothing real is contacted.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MEMBER_IDS, type MemberId } from "@/config/members";
import { createConnection } from "@/lib/google-sheets/connections-service";
import { setSheetsClientForTesting } from "@/lib/google-sheets/client";
import { resetMembersCache } from "@/lib/google-sheets/members-service";
import { saveSubscription } from "@/lib/google-sheets/push-service";
import { invalidateTableCache } from "@/lib/google-sheets/table";
import { notifyEveryone, resetPushDedupeForTesting, setPushSenderForTesting, type PushSender } from "@/lib/push/notify";
import { announceConnectionMilestones, BASELINE_STATE_KEY, countedConnectionIds, dueMilestones, ensureCountingStart, type AnnounceDeps, type CountableConnection, type NotifyAll } from "@/lib/outreach/announce";
import { loadOutreachConfig } from "@/lib/outreach/config";
import { realConnectionsPort, runOutreachCycle, type CycleDeps } from "@/lib/outreach/run";
import { MILESTONE_CLAIM_TTL_MS } from "@/lib/outreach/sheet";
import { TRACKING_TAB } from "@/lib/outreach/types";
import { createConnectionSchema } from "@/lib/validation/connections";
import { FakeSheets, googleError } from "../helpers/fake-sheets";
import { manyContacts, masterGrid, newOutreachSpreadsheet } from "../helpers/outreach";

type Delivery = { member: MemberId; endpoint: string; payload: { title: string; body: string; url: string; tag: string } };
let prod: FakeSheets;
let outreach: ReturnType<typeof newOutreachSpreadsheet>;
let delivered: Delivery[];
let clock = new Date("2026-11-06T06:00:00.000Z");
let store: CountableConnection[]; // the Connections sheet, for the unit-level tests
const now = () => clock;
const OLD = "2026-11-01T00:00:00.000Z"; // before counting starts: historical

const endpointOf = (m: MemberId) => `https://fcm.googleapis.com/fcm/send/${m}-device-1`;
const keys = { p256dh: "BPk1234567890abcd", auth: "auth1234567890" };
const connNotes = () => delivered.filter((d) => /new connections added$/.test(d.payload.title));
const titles = () => delivered.map((d) => d.payload.title);
const realNotify: NotifyAll = async (p, k) => ((await notifyEveryone(p, k)).status === "unreadable" ? "retry" : "done");
const ann = (over: Partial<AnnounceDeps> = {}): AnnounceDeps => ({ sheet: outreach.sheet, notify: realNotify, now, connections: async () => store, ...over });
const cycle = (over: Partial<CycleDeps> = {}): CycleDeps => ({
  config: loadOutreachConfig({ OUTREACH_ENABLED: "true", OUTREACH_SPREADSHEET_ID: "x" } as unknown as NodeJS.ProcessEnv),
  sheet: outreach.sheet,
  connections: realConnectionsPort,
  ledger: async () => new Map(),
  connected: async () => [...MEMBER_IDS],
  notify: realNotify,
  now,
  timezone: "Asia/Kolkata",
  ...over,
});

let seq = 0;
/** Adds `n` unique Connections created at `createdAt` (default: now) to the in-memory Connections sheet. */
const add = (n: number, createdAt = clock.toISOString()) => {
  for (let i = 0; i < n; i++) store.push({ connectionId: `conn_${++seq}`, createdAt });
};
const startCounting = () => ensureCountingStart(outreach.sheet, clock);
const counted = async (seedIds?: readonly string[]) => countedConnectionIds(store, await startCounting(), seedIds).size;
const trackedBySource = (s: string) => outreach.fake.dataRows(TRACKING_TAB).filter((t) => t[0] && t[2] === s).length;
const manualInput = (name: string, i: number, withEmail = true) =>
  createConnectionSchema.parse({ name, company: `Co${i}`, ...(withEmail ? { email: `${name.toLowerCase().replace(/\W/g, "")}${i}@man${i}.example.com` } : {}), roleCategory: "SDE", applyRole: "Software Engineer", status: "Not Connected" });

beforeEach(async () => {
  clock = new Date("2026-11-06T06:00:00.000Z");
  store = [];
  vi.stubEnv("VAPID_PUBLIC_KEY", "test-public-key");
  vi.stubEnv("VAPID_PRIVATE_KEY", "test-private-key");
  prod = new FakeSheets().seedMembers();
  setSheetsClientForTesting(prod);
  resetMembersCache();
  invalidateTableCache();
  resetPushDedupeForTesting();
  delivered = [];
  setPushSenderForTesting(vi.fn<PushSender>(async (sub, payload) => {
    delivered.push({ member: sub.memberId, endpoint: sub.endpoint, payload });
    return { ok: true };
  }));
  for (const m of MEMBER_IDS) await saveSubscription(m, { endpoint: endpointOf(m), keys });
  outreach = newOutreachSpreadsheet(masterGrid([]));
  await outreach.sheet.ensureTabs();
});
afterEach(() => {
  setPushSenderForTesting(null);
  setSheetsClientForTesting(null);
  vi.unstubAllEnvs();
});

/** The exact seed value proposed for OUTREACH_COUNT_MANUAL_IDS: 10001 through 10059 inclusive. */
const SEED = Array.from({ length: 59 }, (_, i) => String(10001 + i));

describe("the counting rule (pure)", () => {
  const T = Date.parse("2026-11-06T06:00:00.000Z");
  it("milestones are 100, 200, 300 ... and nothing below 100", () => {
    expect(dueMilestones(0)).toEqual([]);
    expect(dueMilestones(99)).toEqual([]);
    expect(dueMilestones(100)).toEqual([100]);
    expect(dueMilestones(199)).toEqual([100]);
    expect(dueMilestones(300)).toEqual([100, 200, 300]);
  });

  it("every NEW unique ConnectionID counts once; older ones do not; duplicates and blanks do not inflate it", () => {
    const rows: CountableConnection[] = [
      { connectionId: "a", createdAt: "2026-11-06T06:00:00.000Z" }, { connectionId: "a", createdAt: "2026-11-06T06:00:00.000Z" }, // the same Connection twice
      { connectionId: "b", createdAt: "2026-11-07T00:00:00.000Z" },
      { connectionId: "old", createdAt: OLD }, // historical
      { connectionId: "", createdAt: "2026-11-07T00:00:00.000Z" }, { connectionId: "bad-date", createdAt: "not a date" },
    ];
    expect([...countedConnectionIds(rows, T)].sort()).toEqual(["a", "b"]);
  });

  it("the seed counts exactly the named IDs once, whatever their age; the exact seed is 59 unique IDs 10001-10059", () => {
    expect(SEED).toHaveLength(59);
    expect(new Set(SEED).size).toBe(59);
    expect(SEED[0]).toBe("10001");
    expect(SEED[58]).toBe("10059");
    const rows: CountableConnection[] = [...SEED, ...SEED, "10060", "10000"].map((id) => ({ connectionId: id, createdAt: "2026-11-04T19:00:50.000Z" }));
    expect(countedConnectionIds(rows, T, SEED).size).toBe(59); // 10060 / 10000 are not seeded; duplicates count once
    expect(countedConnectionIds(rows, T).size).toBe(0);
    expect(countedConnectionIds(SEED.slice(0, 3).map((id) => ({ connectionId: id, createdAt: OLD })), T, [...SEED, "99999"]).size).toBe(3); // a seeded ID that does not exist counts nothing
  });

  it("the seed configuration is read locally from OUTREACH_COUNT_MANUAL_IDS only (no timestamp window), deduplicated", () => {
    const cfg = loadOutreachConfig({ OUTREACH_COUNT_MANUAL_IDS: `${SEED.join(",")}, 10001 ,bad id!,` } as unknown as NodeJS.ProcessEnv);
    expect(cfg.countManualIds).toEqual(SEED);
    expect(loadOutreachConfig({} as unknown as NodeJS.ProcessEnv).countManualIds).toEqual([]);
    expect(Object.keys(cfg)).not.toContain("countManual");
  });
});

describe("the counting start is recorded once, safely", () => {
  it("first call records the cycle's start time; later calls (later cycles, restarts) return the SAME value", async () => {
    const first = await ensureCountingStart(outreach.sheet, clock);
    expect(first).toBe(clock.getTime());
    clock = new Date(clock.getTime() + 3_600_000);
    expect(await ensureCountingStart(outreach.sheet, clock)).toBe(first);
    resetPushDedupeForTesting();
    expect(await ensureCountingStart(outreach.sheet, clock)).toBe(first);
    expect(Date.parse((await outreach.sheet.getState(BASELINE_STATE_KEY))!)).toBe(first);
  });

  it("racing cycles all end up with the same start", async () => {
    const starts = await Promise.all(Array.from({ length: 6 }, (_, i) => ensureCountingStart(outreach.sheet, new Date(clock.getTime() + i * 1000))));
    expect(new Set(starts).size).toBe(1);
    expect(await startCounting()).toBe(starts[0]);
  });
});

describe("\"100 new connections added\"", () => {
  it("no notification at 10, 20, 50 or 99 new Connections", async () => {
    await startCounting();
    for (const target of [10, 20, 50, 99]) {
      add(target - (await counted()));
      expect((await announceConnectionMilestones(ann())).announced).toBe(0);
    }
    expect(await counted()).toBe(99);
    expect(delivered).toEqual([]);
  });

  it("exactly one notification at 100, delivered to all three members, opening /connections; nothing repeats", async () => {
    await startCounting();
    add(99);
    await announceConnectionMilestones(ann());
    expect(delivered).toEqual([]);
    add(1);
    expect((await announceConnectionMilestones(ann())).announced).toBe(1);
    expect(connNotes()).toHaveLength(3);
    expect(connNotes().map((d) => d.member).sort()).toEqual(["anni", "lukky", "rishii"]);
    expect(connNotes()[0].payload).toMatchObject({ title: "100 new connections added", url: "/connections" });
    for (let i = 0; i < 5; i++) await announceConnectionMilestones(ann());
    resetPushDedupeForTesting(); // a fresh server instance: the durable claim in Outreach State still prevents a repeat
    await announceConnectionMilestones(ann());
    expect(connNotes()).toHaveLength(3);
    const state = outreach.fake.dataRows("Outreach State").filter((r) => r[0] === "milestone:connections100:100");
    expect(state).toHaveLength(1);
    expect(state[0][1]).toMatch(/^done:/);
  });

  it("next notifications at 200, then 300; titles are always the 100-block, never per-10", async () => {
    await startCounting();
    add(100);
    await announceConnectionMilestones(ann());
    add(99);
    await announceConnectionMilestones(ann());
    expect(connNotes()).toHaveLength(3);
    add(1);
    await announceConnectionMilestones(ann());
    expect(connNotes()).toHaveLength(6);
    add(100);
    await announceConnectionMilestones(ann());
    expect(connNotes()).toHaveLength(9);
    expect(titles().every((t) => t === "100 new connections added")).toBe(true);
    expect(await outreach.sheet.claimedMilestones(now().toISOString())).toEqual(new Set(["connections100:100", "connections100:200", "connections100:300"]));
  });

  it("older historical Connections never trigger a milestone, however many there are", async () => {
    add(450, OLD);
    expect((await announceConnectionMilestones(ann())).announced).toBe(0);
    expect(delivered).toEqual([]);
    expect(await counted()).toBe(0);
  });

  /** The 59 hand-pasted rows: created BEFORE counting started, with the real mix (31 complete, 20 without e-mail, 8 with e-mail but no role fields). */
  const outageRows = () => SEED.forEach((id) => store.push({ connectionId: id, createdAt: "2026-11-04T19:00:50.000Z" }));

  it("the 59 outage rows 10001-10059 each count exactly once toward the first 100 (59 + 41 new = one notification; 40 = none)", async () => {
    add(30, OLD); // historical Connections
    await startCounting();
    outageRows();
    add(40);
    for (let i = 0; i < 3; i++) await announceConnectionMilestones(ann({ seedIds: SEED }));
    expect(delivered).toEqual([]); // 59 + 40 = 99
    expect(await counted(SEED)).toBe(99);
    add(1);
    expect((await announceConnectionMilestones(ann({ seedIds: SEED }))).announced).toBe(1); // 59 + 41 = 100
    for (let i = 0; i < 5; i++) await announceConnectionMilestones(ann({ seedIds: SEED })); // reprocessing never counts them again
    expect(connNotes()).toHaveLength(3);
    expect(await counted(SEED)).toBe(100);
  });

  it("counting is independent of drafting, e-mail availability and role completeness: rows with no e-mail or no role fields count like the rest", async () => {
    await startCounting();
    outageRows();
    // the row data below is irrelevant to the counter; only the Connection's ID and creation time are read
    const richer = store.map((c, i) => ({ ...c, email: i < 31 ? `p${i}@x.example.com` : i < 51 ? "" : `q${i}@x.example.com`, applyRole: i < 31 || i >= 51 ? undefined : "" }));
    expect(countedConnectionIds(richer, await startCounting(), SEED).size).toBe(59);
    expect(countedConnectionIds(richer.filter((c) => !c.email), await startCounting(), SEED).size).toBe(20); // the 20 rows without an e-mail still count
    expect((await announceConnectionMilestones(ann({ seedIds: SEED, connections: async () => richer }))).total).toBe(59);
  });

  it("without the seed the pre-existing outage rows are historical and not counted", async () => {
    await startCounting();
    outageRows();
    expect(await counted()).toBe(0);
  });

  it("reprocessing and a repeated listing of the same Connections never change the count", async () => {
    await startCounting();
    add(60);
    outageRows();
    expect(countedConnectionIds([...store, ...store, ...store], await startCounting(), SEED).size).toBe(119);
  });

  it("overlapping executions announce a milestone exactly once", async () => {
    await startCounting();
    add(100);
    const calls: string[] = [];
    const slow: NotifyAll = async (_p, k) => { calls.push(k); await new Promise((r) => setTimeout(r, 15)); return "done"; };
    const results = await Promise.all(Array.from({ length: 6 }, () => announceConnectionMilestones(ann({ notify: slow }))));
    expect(calls).toHaveLength(1);
    expect(results.reduce((n, r) => n + r.announced, 0)).toBe(1);
  });

  it("delivery failure releases the claim: nothing lost, nothing repeated", async () => {
    await startCounting();
    add(100);
    let attempts = 0;
    const flaky: NotifyAll = async (p, k) => (++attempts <= 2 ? "retry" : realNotify(p, k));
    expect((await announceConnectionMilestones(ann({ notify: flaky }))).announced).toBe(0);
    expect((await announceConnectionMilestones(ann({ notify: flaky }))).announced).toBe(0);
    expect(delivered).toEqual([]);
    expect((await announceConnectionMilestones(ann({ notify: flaky }))).announced).toBe(1);
    expect((await announceConnectionMilestones(ann({ notify: flaky }))).announced).toBe(0);
    expect(connNotes()).toHaveLength(3);
    add(100);
    await announceConnectionMilestones(ann({ notify: async () => { throw new Error("boom"); } })); // a throwing notifier is a failed delivery
    expect((await announceConnectionMilestones(ann())).announced).toBe(1);
  });

  it("device lookup failure at the push layer is a retry, not a loss", async () => {
    await startCounting();
    add(100);
    prod.failAll = googleError(500);
    expect((await announceConnectionMilestones(ann())).announced).toBe(0);
    prod.failAll = null;
    invalidateTableCache();
    expect((await announceConnectionMilestones(ann())).announced).toBe(1);
    expect(connNotes()).toHaveLength(3);
  });

  it("a crash after claiming but before delivering is recovered once the claim goes stale, and not before", async () => {
    await startCounting();
    add(100);
    expect(await outreach.sheet.claimMilestone("connections100:100", "crashed-worker", clock.toISOString())).toBe(true);
    expect((await announceConnectionMilestones(ann())).announced).toBe(0);
    clock = new Date(clock.getTime() + MILESTONE_CLAIM_TTL_MS + 1000);
    expect((await announceConnectionMilestones(ann())).announced).toBe(1);
    expect(connNotes()).toHaveLength(3);
  });

  it("only opted-in devices receive it, one notification per device", async () => {
    prod.tabs.set("PushSubscriptions", prod.rows("PushSubscriptions").filter((r) => r[1] !== "rishii"));
    invalidateTableCache();
    await startCounting();
    add(100);
    await announceConnectionMilestones(ann());
    expect(connNotes().some((d) => d.member === "rishii")).toBe(false);
    const eps = connNotes().map((d) => d.endpoint);
    expect(new Set(eps).size).toBe(eps.length);
  });
});

describe("through the real cron cycle (the counting start is taken BEFORE the cycle registers or imports anything)", () => {
  const realClock = () => new Date();
  const withMaster = async (n: number) => {
    outreach = newOutreachSpreadsheet(masterGrid(manyContacts(n)));
    await outreach.sheet.ensureTabs();
  };
  const startNow = async () => Date.parse((await outreach.sheet.getState(BASELINE_STATE_KEY))!);
  const countedNow = async (seedIds: readonly string[] = []) => countedConnectionIds(await realConnectionsPort.listFresh(), await startNow(), seedIds).size;
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

  it("first-cycle imports all count: the start is recorded before the import step, so none is excluded", async () => {
    await withMaster(12);
    await runOutreachCycle(cycle({ now: realClock }));
    const imported = trackedBySource("outreach-database");
    expect(imported).toBeGreaterThan(0);
    expect(await countedNow()).toBe(imported);
  });

  it("future imports count exactly once, however many cycles reprocess them", async () => {
    await withMaster(12);
    await runOutreachCycle(cycle({ now: realClock }));
    const afterFirst = await countedNow();
    await sleep(5);
    for (let i = 0; i < 4; i++) await runOutreachCycle(cycle({ now: realClock }));
    expect(trackedBySource("outreach-database")).toBeGreaterThan(afterFirst);
    expect(await countedNow()).toBe(trackedBySource("outreach-database"));
    expect(outreach.fake.dataRows("Outreach State").filter((r) => r[0] === BASELINE_STATE_KEY)).toHaveLength(1);
  });

  it("first-cycle manual additions count once; a Connection that existed before the first cycle is historical (not counted)", async () => {
    await createConnection("anni", manualInput("Before Cycle", 1)); // existed before counting started
    await sleep(5);
    const created = async () => {
      if (!(await realConnectionsPort.listFresh()).some((c) => c.name === "During Cycle")) await createConnection("lukky", manualInput("During Cycle", 2)); // added while the FIRST cycle runs
      return { checked: 0, created: 0, remaining: 0 };
    };
    await runOutreachCycle(cycle({ now: realClock, draft: created }));
    await sleep(5);
    await runOutreachCycle(cycle({ now: realClock }));
    expect(await countedNow()).toBe(1);
    for (let i = 0; i < 3; i++) await runOutreachCycle(cycle({ now: realClock }));
    expect(await countedNow()).toBe(1);
  });

  it("future manual additions count exactly once, including one WITHOUT an e-mail address (which is never drafted)", async () => {
    await runOutreachCycle(cycle({ now: realClock })); // first cycle: start recorded
    await sleep(5);
    await createConnection("anni", manualInput("Future A", 0));
    await createConnection("lukky", manualInput("Future B", 1));
    await createConnection("rishii", manualInput("No Email", 2, false));
    await vi.waitFor(() => expect(titles().filter((t) => t.includes("added a connection")).length).toBe(6)); // the existing per-Connection notice is untouched
    const res = await runOutreachCycle(cycle({ now: realClock }));
    expect(res.manual?.registered).toBe(2); // the one without an e-mail address is not registered for drafting ...
    for (let i = 0; i < 3; i++) await runOutreachCycle(cycle({ now: realClock }));
    expect(await countedNow()).toBe(3); // ... but it still counts, once
    expect(connNotes()).toEqual([]); // below 100: no milestone, and never an "emails sent" notification
    expect(titles().some((t) => /emails sent/.test(t))).toBe(false);
  });

  it("if the counting start cannot be recorded, that cycle imports nothing and announces nothing; the next cycle records it and every import counts", async () => {
    await withMaster(12);
    const failing = Object.create(outreach.sheet) as typeof outreach.sheet;
    failing.getState = async () => { throw new Error("Sheets unavailable"); };
    const first = await runOutreachCycle(cycle({ now: realClock, sheet: failing }));
    expect(first.errors.some((e) => e.startsWith("counting-start"))).toBe(true);
    expect(first.import).toBeUndefined();
    expect(first.announced).toBeUndefined();
    expect(trackedBySource("outreach-database")).toBe(0);
    expect(await outreach.sheet.getState(BASELINE_STATE_KEY)).toBeUndefined();
    await runOutreachCycle(cycle({ now: realClock }));
    const imported = trackedBySource("outreach-database");
    expect(imported).toBeGreaterThan(0);
    expect(await countedNow()).toBe(imported);
  });

  it("overlapping cycles record one start, register each Connection once, and count each once", async () => {
    await withMaster(12);
    await createConnection("anni", manualInput("Overlap", 9));
    await sleep(5);
    await Promise.all(Array.from({ length: 4 }, () => runOutreachCycle(cycle({ now: realClock }))));
    await runOutreachCycle(cycle({ now: realClock }));
    expect(outreach.fake.dataRows("Outreach State").filter((r) => r[0] === BASELINE_STATE_KEY)).toHaveLength(1);
    const rows = (await outreach.sheet.readTracking()).records;
    expect(new Set(rows.map((r) => r.connectionId)).size).toBe(rows.length);
    expect(await countedNow()).toBe(rows.filter((r) => r.source === "outreach-database").length);
  });

  it("the seed configured on the cycle counts a pre-existing row once, through the real notification path", async () => {
    // a hand-pasted-style row: it exists before counting starts (older CreatedAt) and has no e-mail
    const now0 = new Date("2026-11-14T19:00:50.000Z");
    await createConnection("lukky", createConnectionSchema.parse({ name: "Pasted Row", company: "Co", roleCategory: "SDE", applyRole: "Software Engineer", status: "Not Connected" }), now0);
    const [row] = (await realConnectionsPort.listFresh()).filter((c) => c.name === "Pasted Row");
    const cfg = loadOutreachConfig({ OUTREACH_ENABLED: "true", OUTREACH_SPREADSHEET_ID: "x", OUTREACH_COUNT_MANUAL_IDS: row.connectionId } as unknown as NodeJS.ProcessEnv);
    await runOutreachCycle(cycle({ now: realClock, config: cfg }));
    expect(await countedNow([row.connectionId])).toBe(1);
    expect(await countedNow()).toBe(0);
  });
});

describe("existing notifications are unchanged", () => {
  it("a Connection a member adds by hand still notifies the OTHER two members with the existing wording", async () => {
    await createConnection("anni", createConnectionSchema.parse({ name: "Max Manual", company: "Zed", role: "CTO", email: "max@zed.example.com", roleCategory: "SDE", applyRole: "Software Engineer", status: "Not Connected" }));
    await vi.waitFor(() => expect(delivered.length).toBe(2));
    expect(delivered.map((d) => d.member).sort()).toEqual(["lukky", "rishii"]);
    expect(delivered[0].payload).toMatchObject({ title: "Anni added a connection: Max Manual", url: expect.stringMatching(/^\/connections\?connection=conn_/) });
    await runOutreachCycle(cycle());
    expect(connNotes()).toEqual([]);
  });
});
