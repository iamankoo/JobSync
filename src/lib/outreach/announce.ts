/**
 * The ONE milestone notification raised by JobSync's automation, delivered to every member's registered devices:
 *
 *   "100 new connections added"   one notification per 100 NEW unique Connections (100, 200, 300, ...), manual and imported together
 *
 * There is no notification for every 10 Connections, for drafts created, or for e-mails sent (JobSync no longer sends e-mail at all). A Connection a member
 * adds by hand in the app also keeps its own existing "<member> added a connection" notice.
 *
 * What counts (countedConnectionIds): each unique ConnectionID in the Connections sheet ONCE, when it is NEW, meaning either
 *   - it was created at or after the COUNTING START (manual and JobSync-imported Connections alike; a contact that was only linked to an existing Connection was
 *     not created now, so it is not new), or
 *   - its ID is named by the one-time outage seed (OUTREACH_COUNT_MANUAL_IDS): rows members pasted directly into the sheet before counting started.
 * The count is read from the Connections sheet itself, NOT from drafting: it does not depend on drafting success, a missing e-mail address, missing role
 * fields, review flags or whether a tracking row exists. A set of IDs makes every Connection count exactly once however often it is reprocessed. Older
 * historical Connections are neither new nor seeded, so they never trigger a milestone. (A Connection deleted later lowers the live count; milestones already
 * announced stay announced, so nothing is ever repeated.)
 *
 * Counting start: the time at which the very first cycle with notifications began, recorded ONCE in the Outreach State tab ("connections-notify-baseline",
 * an ISO time) at the START of that cycle, before Connections are registered or imported. Everything created from that moment on, including that cycle's own
 * imports and manual additions, is therefore counted. Two cycles racing to write it end up with the same value (the first row wins for every reader).
 * Milestone k is due when the count reaches 100 * k.
 *
 * Exactly-once: each milestone is CLAIMED in the Outreach State tab before delivery (ordered append, first row wins; see OutreachSheet.claimMilestone),
 * delivered, then marked done. Cron retries and overlapping executions cannot announce it twice. If the devices could not be reached the claim is released,
 * so the next pass delivers it; a claim of a process that died goes stale after 10 minutes and is retried. Delivery itself (opt-in device subscriptions, one
 * notification per device, all three members, VAPID gate) is lib/push/notify.ts.
 */
import { randomUUID } from "node:crypto";
import { nowIso } from "@/lib/utils/time";
import { newConnectionsPayload, type PushPayload } from "@/lib/push/payload";
import type { OutreachSheet } from "./sheet";

/** "done" = handled (delivered, or nothing could ever be delivered); "retry" = the devices could not be looked up, try again later. */
export type NotifyAll = (payload: PushPayload, eventKey: string) => Promise<"done" | "retry">;

export const MILESTONE_SIZE = 100;
/** Bounds the work of one cron call. */
export const MAX_ANNOUNCEMENTS_PER_RUN = 25;
export const BASELINE_STATE_KEY = "connections-notify-baseline";
const MILESTONE_KIND = "connections100";

/** The only fields the counter reads from a Connection. */
export interface CountableConnection {
  connectionId: string;
  createdAt: string;
}

export interface AnnounceDeps {
  /** ConnectionIDs of the one-time outage seed (config.countManualIds). Absent / empty = nothing is seeded. */
  seedIds?: readonly string[];
  /** Counting start (ms), when the cycle already recorded it at its start (see ensureCountingStart). Absent = read (or record now) here. */
  since?: number;
  /** The Connections sheet's rows (the cycle passes the list it already read, so no extra Sheets read is made). */
  connections: () => Promise<readonly CountableConnection[]>;
  sheet: Pick<OutreachSheet, "claimMilestone" | "completeMilestone" | "releaseMilestone" | "claimedMilestones" | "getState" | "setState">;
  notify: NotifyAll;
  now: () => Date;
}

const parseStart = (v: string | undefined): number => {
  const t = v ? Date.parse(v) : NaN;
  return Number.isFinite(t) ? t : NaN;
};

/**
 * Records the counting start ONCE and returns it (ms). Call it at the START of a cycle, before Connections are registered or imported.
 * Idempotent and safe across restarts and racing cycles: it re-reads after writing, and the first row of the key wins for every reader.
 */
export async function ensureCountingStart(sheet: Pick<OutreachSheet, "getState" | "setState">, now: Date): Promise<number> {
  const existing = parseStart(await sheet.getState(BASELINE_STATE_KEY));
  if (Number.isFinite(existing)) return existing;
  await sheet.setState(BASELINE_STATE_KEY, nowIso(now), nowIso(now));
  const stored = parseStart(await sheet.getState(BASELINE_STATE_KEY));
  return Number.isFinite(stored) ? stored : now.getTime();
}

/** Unique ConnectionIDs that count toward the 100-Connection milestones (see the header). Independent of drafting, e-mail and role completeness. */
export function countedConnectionIds(connections: readonly CountableConnection[], since: number, seedIds: readonly string[] = []): Set<string> {
  const seed = new Set(seedIds);
  const out = new Set<string>();
  for (const c of connections) {
    const id = c.connectionId?.trim();
    if (!id) continue;
    const created = Date.parse(c.createdAt);
    if (seed.has(id) || (Number.isFinite(created) && created >= since)) out.add(id);
  }
  return out;
}

/** Confirmed sends recorded in the Send Ledger, each recipient once. Kept for reporting the immutable history only; nothing is announced from it. */
export function confirmedSendCount(ledger: readonly { status: string; sendKey: string; gmailMessageId: string }[]): number {
  return new Set(ledger.filter((r) => r.status === "sent" && r.gmailMessageId.trim() !== "").map((r) => r.sendKey)).size;
}

export interface MilestoneResult {
  announced: number;
  /** Counted Connections (new since counting started, plus the seed). */
  total: number;
  /** Highest milestone (a multiple of 100) delivered or already announced. */
  announcedUpTo: number;
}

/** Milestones due for `total` counted Connections: 100, 200, ... (nothing below 100). */
export function dueMilestones(total: number): number[] {
  const out: number[] = [];
  for (let n = MILESTONE_SIZE; n <= total; n += MILESTONE_SIZE) out.push(n);
  return out;
}

/** "100 new connections added", "200 ...": manual and imported Connections together. */
export async function announceConnectionMilestones(deps: AnnounceDeps): Promise<MilestoneResult> {
  const since = deps.since ?? (await ensureCountingStart(deps.sheet, deps.now()));
  const total = countedConnectionIds(await deps.connections(), since, deps.seedIds).size;
  const result: MilestoneResult = { announced: 0, total, announcedUpTo: 0 };
  const claimed = await deps.sheet.claimedMilestones(nowIso(deps.now()));
  for (const n of dueMilestones(total)) {
    const key = `${MILESTONE_KIND}:${n}`;
    if (claimed.has(key)) {
      result.announcedUpTo = n;
      continue; // already announced (or being announced by another execution)
    }
    if (result.announced >= MAX_ANNOUNCEMENTS_PER_RUN) break;
    const claimId = randomUUID();
    if (!(await deps.sheet.claimMilestone(key, claimId, nowIso(deps.now())))) {
      result.announcedUpTo = n;
      continue; // another execution got it first
    }
    const verdict = await deps.notify(newConnectionsPayload(n), `jobsync-${MILESTONE_KIND}-milestone:${n}`).catch((): "retry" => "retry");
    if (verdict === "retry") {
      await deps.sheet.releaseMilestone(key, claimId, nowIso(deps.now())); // nothing delivered: a later pass may claim it again
      break;
    }
    await deps.sheet.completeMilestone(key, claimId, nowIso(deps.now())); // durable "announced" record
    result.announced += 1;
    result.announcedUpTo = n;
  }
  return result;
}
