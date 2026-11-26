/**
 * One outreach cycle: register manual connections, import today's share of the Outreach Database, run the existing drafting
 * worker (so imported and manual connections go through the SAME pipeline), then sync statuses and counters. Every step is
 * idempotent, so a cron retry or an interrupted run simply continues. It cannot send email (see send-gate.ts).
 */
import { MEMBER_IDS, type MemberId } from "@/config/members";
import { sheetsRateLimitHits } from "@/lib/google-sheets/client";
import { createConnection } from "@/lib/google-sheets/connections-service";
import { completePastedConnections, type PastedRowsResult } from "@/lib/google-sheets/pasted-connections";
import { readConnectionsLocated } from "@/lib/google-sheets/repositories";
import { isGmailConnected } from "@/lib/gmail/drafts";
import { readDraftLedger, recordDraft, readGmailAccounts } from "@/lib/gmail/store";
import { getDraftPresence } from "@/lib/gmail/draft-backlog";
import { withParkedReason } from "@/lib/gmail/draft-flags";
import { inspectDraftFor, reconcileDraftSend, readDraftFor, sendDraftFor } from "@/lib/gmail/send";
import { existingResumes } from "@/lib/network-finder/gateways";
import { updateConnection } from "@/lib/google-sheets/connections-service";
import { buildRealDeps } from "@/lib/network-finder/run";
import { runPendingDrafts } from "@/lib/network-finder/pipeline";
import { resolveTimezone } from "@/lib/utils/time";
import { createConnectionSchema } from "@/lib/validation/connections";
import { loadOutreachConfig, type OutreachConfig } from "./config";
import { eligibleIdSet, firstInDuplicateGroups, importEligibility, parseMasterRows } from "./contacts";
import { resolvePriorityContacts } from "./priority";
import { runOutreachImport, type ConnectionsPort, type ImportResult } from "./importer";
import { decideImport, manualBacklog } from "./import-schedule";
import { adoptExistingDrafts, type AdoptResult } from "./existing-drafts";
import { registerManualConnections } from "./manual";
import type { OutreachSheet } from "./sheet";
import { openOutreachSheet } from "./open-sheet";
import { readImportSwitch } from "./import-switch";
import { computeCounters, syncTracking, todayOf, type LedgerEntry } from "./sync";
import { announceConnectionMilestones, ensureCountingStart, type NotifyAll } from "./announce";
import { runGmailHealth, type GmailHealthDeps, type GmailHealthResult } from "./gmail-health";
import { notifyEveryone, notifyMember } from "@/lib/push/notify";
import { runSendStep, type SendDeps, type SendRunResult } from "./send-workflow";
import { SENDING_ENABLED, type DailyCounters } from "./types";

/** Longer than a cycle's hard stop (see background.ts), so a killed cycle never holds the lock past the next call; a normal cycle releases it at once. */
export const OUTREACH_LOCK_TTL_MS = 150_000;
/** Contacts that need a person (review / blocked / recorded as unsendable) are re-checked about every 30 minutes (every 15th call), not on every call (see SendDeps.reviewRecheckEvery). */
export const REVIEW_RECHECK_EVERY = 15;
/** How long (from the start of the call) the send step may START new sends: the usual slice. */
export const SEND_SLICE_MS = 10_000;
/** Bookkeeping that registers/parks old drafts runs BEFORE sending: it gets a small slice and batch so it can never use the Sheets quota sending needs. */
export const ADOPT_SLICE_MS = 6_000;
export const ADOPT_BATCH = 8;
export const SEND_SLICE_BACKLOG_MS = 16_000;
/**
 * Send-first mode: how long (from the start of the cycle) the send step may START new sends. One attempt takes about 13 s and may overrun the slice, and the
 * wrap-up (park notes, status sync, counters) needs about 20 s, so this stays well inside the 110 s hard stop (see background.ts).
 */
export const SEND_FIRST_SLICE_MS = 60_000;
/** When Google answers 429 this often within one run, drafting (the slowest step) yields for this run; sending and importing already ran. */
export const DRAFT_YIELD_AFTER_RATE_LIMITS = 8;

/** Send-first starts at this many saved drafts: the configured threshold, or 1 when every JobSync draft is to be sent (the mode then runs until none is left). */
export const sendFirstThreshold = (c: Pick<OutreachConfig, "sendFirstAt" | "sendAllDrafts" | "sendFirstSuspended">) => (c.sendFirstSuspended ? 0 : c.sendAllDrafts ? 1 : c.sendFirstAt);

export interface CycleDeps {
  config: OutreachConfig;
  sheet: Partial<Pick<OutreachSheet, "readPriority">> & Pick<OutreachSheet, "ensureTabs" | "readMaster" | "readTracking" | "appendTracking" | "updateTracking" | "upsertCounters" | "acquireLock" | "releaseLock" | "readSendLedger" | "claimMilestone" | "completeMilestone" | "releaseMilestone" | "claimedMilestones" | "getState" | "setState">;
  connections: ConnectionsPort;
  /** Completes rows pasted straight into the Connections sheet with only an e-mail (see google-sheets/pasted-connections.ts). Absent = skipped. */
  completePasted?: () => Promise<PastedRowsResult>;
  ledger(): Promise<ReadonlyMap<string, LedgerEntry>>;
  connected(): Promise<MemberId[]>;
  /** The existing drafting worker (same one the Network Finder cron runs). Absent = skip drafting this call. */
  draft?: (limit: number) => Promise<{ checked: number; created: number; remaining: number } | "busy">;
  /** The send step. Only ever called when `gate` is true; the real wiring does not even construct it while the gate is closed. `sendFirst`: use the long slice. */
  send?: (opts?: { sendFirst?: boolean }) => Promise<SendRunResult>;
  /**
   * How many real, eligible JobSync drafts are saved in the members' Gmail, or null when it cannot be counted. Not wired in production (sending is disabled).
   * At or above `config.sendFirstAt` the cycle runs in send-first mode. null never switches the mode on.
   */
  savedDrafts?: () => Promise<number | null>;
  /** Notes on a draft-ledger row why its draft cannot be sent (null clears it). Only the note changes; the Gmail draft is never touched. */
  parkDraft?: (draftKey: string, reason: string | null) => Promise<void>;
  /** Tells a member privately when their Gmail authorisation has lapsed or is about to (see gmail-health.ts). Absent = no alerts. */
  gmailHealth?: Pick<GmailHealthDeps, "accounts" | "notifyMember">;
  /** Delivers a system notification to every member's devices ("10 connections added", "10 emails sent"). Absent = no notifications. */
  notify?: NotifyAll;
  /**
   * The sidebar's Outreach Import switch (see import-switch.ts), read FRESH: true = ON. Checked when the import step starts AND again right before every
   * Connection the importer would create, so switching OFF stops even a claim already queued or a cycle already running. Absent = ON (unchanged
   * behaviour). A failed read counts as OFF for the import (fail closed). Drafting enforces the same switch itself (pipeline.ts runPendingDrafts).
   */
  importSwitch?: () => Promise<boolean>;
  /** Defaults to the compile-time SENDING_ENABLED (false). Tests pass true together with MOCK ports. */
  gate?: boolean;
  now: () => Date;
  timezone: string;
  deadline?: number;
  /** Number of Sheets 429 responses seen so far in this run (absent = never yield). */
  rateLimitHits?: () => number;
}

export interface CycleResult {
  ran: boolean;
  reason?: "disabled" | "busy";
  /** "send-first": the saved-draft backlog reached the threshold, so only sending (and its bookkeeping) ran in this cycle. */
  mode?: "normal" | "send-first";
  /** The saved-draft count that decided the mode (absent when it could not be counted). */
  savedDrafts?: number;
  /** Pasted e-mail-only rows made into real Connections in this call (counts only). */
  pasted?: PastedRowsResult;
  manual?: { registered: number; alreadyTracked: number; skipped: number };
  /** Unsent JobSync drafts of Connections that had no tracking row yet (any age), brought into the send workflow. */
  existing?: AdoptResult;
  import?: ImportResult;
  drafts?: { checked: number; created: number; remaining: number } | "busy" | "skipped";
  send?: SendRunResult;
  announced?: { connections: number; sentBlocks: number };
  /** Members whose Gmail authorisation has lapsed / is about to, and how many private alerts were sent in this call. */
  gmail?: GmailHealthResult;
  counters?: DailyCounters;
  errors: string[];
}

export async function runOutreachCycle(deps: CycleDeps): Promise<CycleResult> {
  if (!deps.config.enabled) return { ran: false, reason: "disabled", errors: [] };
  const t = deps.now().getTime();
  if (!(await deps.sheet.acquireLock(t, OUTREACH_LOCK_TTL_MS))) return { ran: false, reason: "busy", errors: [] };
  const result: CycleResult = { ran: true, errors: [] };
  const step = async <T>(name: string, fn: () => Promise<T>): Promise<T | undefined> => {
    const began = Date.now();
    try {
      return await fn();
    } catch (err) {
      result.errors.push(`${name}: ${err instanceof Error ? err.name : "error"}`);
      return undefined;
    } finally {
      // Timing only (no data): shows which step used the call's time when a call is slow or times out.
      const ms = Date.now() - began;
      if (ms >= 2_000) console.log(`[outreach-step] ${name} ${ms}ms`);
    }
  };
  try {
    await deps.sheet.ensureTabs();
    // The 100-Connection counter starts HERE, before this cycle registers or imports anything, so this cycle's own Connections count (recorded once, see announce.ts).
    const countingStart = deps.notify ? await step("counting-start", () => ensureCountingStart(deps.sheet, deps.now())) : undefined;
    const gate: boolean = deps.gate ?? SENDING_ENABLED;
    // SEND-FIRST: with enough drafts already saved in Gmail, the only work is sending them. Nothing that creates more work (registering Connections, adopting
    // old drafts, importing, drafting) runs until the backlog is below the threshold. A count that fails (null) never switches the mode on.
    let sendFirst = false;
    if (gate && deps.send && deps.savedDrafts && sendFirstThreshold(deps.config) > 0) {
      const saved = (await step("saved-drafts", () => deps.savedDrafts!())) ?? null;
      if (saved !== null) {
        result.savedDrafts = saved;
        sendFirst = saved >= sendFirstThreshold(deps.config);
      }
    }
    result.mode = sendFirst ? "send-first" : "normal";
    // A row pasted into the Connections sheet with only an e-mail is completed FIRST, so the manual registration below sees it as a normal manual Connection.
    if (!sendFirst && deps.completePasted) result.pasted = await step("pasted-rows", () => deps.completePasted!());
    if (!sendFirst) result.manual = await step("manual", () => registerManualConnections({ sheet: deps.sheet, connections: deps.connections, now: deps.now, since: deps.config.manualSince }));
    // EVERY unsent JobSync draft in the members' Gmail, however old, must be looked at by the send step: register the Connections that have none yet.
    if (!sendFirst) result.existing = await step("existing-drafts", () => adoptExistingDrafts({ sheet: deps.sheet, connections: deps.connections, ledger: deps.ledger, now: deps.now, ...(deps.parkDraft ? { park: deps.parkDraft } : {}), deadline: Math.min(deps.deadline ?? Infinity, Date.now() + ADOPT_SLICE_MS), perRun: ADOPT_BATCH }));
    // Sending runs FIRST with its own time slice, so slow drafting or Sheets back-off can never starve it.
    if (gate && deps.send) result.send = await step("send", () => deps.send!({ sendFirst }));
    else result.send = { status: "disabled", sent: 0, blocked: 0, needsReview: 0, failed: 0, waiting: 0, duplicatesPrevented: 0, reconciled: 0, stoppedBecause: "none", errors: [] };
    // With notifications on, JobSync creates no new Connection until the counting start is recorded (a failed record is retried next cycle), so none is ever created uncounted.
    const countingReady = !deps.notify || countingStart !== undefined;
    if (!sendFirst && countingReady) result.import = await step("import", async () => {
      // The owner's schedule decides whether and how much to import now (pause, daily start time, batches of 50 that are drafted and sent first).
      const at = deps.now();
      // OUTREACH IMPORT SWITCH: OFF (or unreadable) = nothing is imported in this cycle; checked before anything else, so an OFF cycle reads nothing more.
      if (deps.importSwitch) {
        const on = await deps.importSwitch().then((v) => (v ? "on" : "off"), () => "unreadable" as const);
        if (on !== "on") {
          const reason = on === "off" ? "Outreach Import is switched OFF in the sidebar; no Connection is imported from the Outreach Database" : "the Outreach Import switch could not be read; nothing is imported in this cycle";
          return { day: todayOf(at, deps.timezone), importedThisRun: 0, importedToday: 0, dailyLimit: deps.config.dailyLimit, resumed: 0, linkedExisting: 0, failed: 0, stoppedBecause: "switched-off", masterRejected: 0, queueRemaining: 0, errors: [], schedule: { reason, windowStart: "", importedInWindow: 0 } } satisfies ImportResult;
        }
      }
      const allowed = deps.importSwitch ? { allowed: deps.importSwitch } : {};
      const { records } = await deps.sheet.readTracking();
      // MANUAL FIRST: Connections added by hand (by a member in the app, or pasted into the Connections sheet) are registered and drafted before the big
      // Outreach Database is touched. The import waits while any of them is still waiting for its drafts, or when they could not be registered this cycle.
      const waiting = result.manual === undefined ? -1 : manualBacklog(records, at.getTime());
      if (waiting !== 0) {
        const reason = waiting < 0 ? "manual Connections could not be registered this cycle; the Outreach Database import waits" : `${waiting} manual Connection(s) are still being drafted; the Outreach Database import resumes when they are done`;
        return { day: todayOf(at, deps.timezone), importedThisRun: 0, importedToday: 0, dailyLimit: deps.config.dailyLimit, resumed: 0, linkedExisting: 0, failed: 0, stoppedBecause: "manual-first", masterRejected: 0, queueRemaining: 0, errors: [], schedule: { reason, windowStart: "", importedInWindow: 0 } } satisfies ImportResult;
      }
      const sched = deps.config.importSchedule;
      if (!sched) return runOutreachImport({ sheet: deps.sheet, connections: deps.connections, now: deps.now, timezone: deps.timezone, dailyLimit: deps.config.dailyLimit, perRun: deps.config.perRun, ownerOverride: deps.config.ownerOverride, staleClaimMs: 120_000, ...allowed, ...(deps.deadline ? { deadline: deps.deadline } : {}) });
      const plan = decideImport(records, at, deps.timezone, sched);
      const schedule = { windowStart: plan.windowStart, importedInWindow: plan.importedInWindow, ...(plan.allowed ? { batch: plan.batch } : { reason: plan.reason }) };
      if (!plan.allowed) {
        return { day: todayOf(at, deps.timezone), importedThisRun: 0, importedToday: plan.importedInWindow, dailyLimit: sched.dailyLimit, resumed: 0, linkedExisting: 0, failed: 0, stoppedBecause: "scheduled", masterRejected: 0, queueRemaining: 0, errors: [], schedule } satisfies ImportResult;
      }
      // The importer keeps its own rolling-24 h guard; it is told to allow exactly `take` more than it already counts, so the schedule is the limit.
      const rolling = records.filter((r) => r.source === "outreach-database" && Date.parse(r.claimedAt) > at.getTime() - 86_400_000 && (r.importStatus === "added" || r.importStatus === "importing") && r.lastError !== "linked-existing").length;
      const res = await runOutreachImport({ sheet: deps.sheet, connections: deps.connections, now: deps.now, timezone: deps.timezone, dailyLimit: rolling + plan.take, perRun: Math.min(deps.config.perRun, plan.take), ownerOverride: deps.config.ownerOverride, staleClaimMs: 120_000, ...allowed, ...(deps.deadline ? { deadline: deps.deadline } : {}) });
      return { ...res, schedule };
    });
    const pressured = (deps.rateLimitHits?.() ?? 0) >= DRAFT_YIELD_AFTER_RATE_LIMITS;
    result.drafts = deps.draft && !pressured && !sendFirst ? ((await step("drafts", () => deps.draft!(deps.config.draftsPerRun))) ?? "skipped") : "skipped";
    let latestConnections: Awaited<ReturnType<ConnectionsPort["listFresh"]>> | undefined;
    const sync = () =>
      step("sync", async () => {
        const connections = await deps.connections.listFresh();
        latestConnections = connections; // the 100-Connection counter reuses this list: no extra Sheets read
        await syncTracking({ sheet: deps.sheet, ledger: await deps.ledger(), connected: await deps.connected(), connections, now: deps.now });
      });
    await sync();
    // System notifications to all three members: only AFTER the work they describe is saved and confirmed in the ledgers.
    if (deps.notify && countingStart !== undefined) {
      const notify = deps.notify;
      const ctx = { sheet: deps.sheet, notify, now: deps.now, connections: async () => latestConnections ?? deps.connections.listFresh(), ...(countingStart !== undefined ? { since: countingStart } : {}), ...(deps.config.countManualIds?.length ? { seedIds: deps.config.countManualIds } : {}) };
      const added = await step("announce-connections", () => announceConnectionMilestones(ctx));
      result.announced = { connections: added?.announced ?? 0, sentBlocks: 0 }; // no e-mail is sent, so there is no "emails sent" notification
    }
    if (deps.gmailHealth) {
      const health = deps.gmailHealth;
      result.gmail = await step("gmail-health", () => runGmailHealth({ sheet: deps.sheet, accounts: health.accounts, notifyMember: health.notifyMember, now: deps.now, timezone: deps.timezone }));
    }
    await step("counters", async () => {
      const { records } = await deps.sheet.readTracking();
      const { records: ledger } = await deps.sheet.readSendLedger();
      const parsed = parseMasterRows(await deps.sheet.readMaster());
      const tracked = new Set(records.map((r) => r.contactId));
      const first = firstInDuplicateGroups(parsed.contacts);
      let remaining = [...eligibleIdSet(parsed)].filter((id) => !tracked.has(id)).length;
      // Priority contacts that are not in Master Contacts at all (promoted ones are already counted above).
      if (deps.sheet.readPriority) {
        const inMaster = new Set(parsed.contacts.map((c) => c.contactId));
        remaining += resolvePriorityContacts(await deps.sheet.readPriority(), parsed).contacts.filter((c) => !inMaster.has(c.contactId) && !tracked.has(c.contactId) && importEligibility(c, first).eligible).length;
      }
      result.counters = computeCounters(records, todayOf(deps.now(), deps.timezone), remaining, { ledger, masterIds: new Set(parsed.contacts.map((c) => c.contactId)) });
      await deps.sheet.upsertCounters(result.counters, deps.now().toISOString());
    });
  } catch (err) {
    result.errors.push(`setup: ${err instanceof Error ? err.message.slice(0, 160) : "error"}`);
  } finally {
    await deps.sheet.releaseLock(deps.now().getTime()).catch(() => undefined);
  }
  return result;
}

/** The OutreachSheet on the Outreach Database spreadsheet (now in open-sheet.ts, unchanged; re-exported here for existing callers). */
export { openOutreachSheet };

export const realConnectionsPort: ConnectionsPort = {
  listFresh: async () => (await readConnectionsLocated({ fresh: true })).items.map((i) => i.value),
  create: (owner, input) => createConnection(owner, createConnectionSchema.parse(input), new Date(), { notify: false }),
};

/** The real Gmail send wiring. Constructed ONLY when the compile-time gate is open (never in the shipped state). */
export function buildRealSendDeps(config: OutreachConfig, sheet: OutreachSheet, timezone: string, deadline?: number): SendDeps {
  return {
    gate: SENDING_ENABLED,
    sheet,
    gmail: {
      address: async (m) => (await readGmailAccounts({ fresh: true })).find((a) => a.memberId === m && a.status === "connected")?.email ?? null,
      readDraft: (m, id) => readDraftFor(m, id),
      send: (m, id) => sendDraftFor(m, id),
      reconcile: (m, id, thread, sinceMs) => reconcileDraftSend(m, id, thread, undefined, sinceMs),
      inspect: (m, id, thread) => inspectDraftFor(m, id, thread),
    },
    // The cached drafts.list (send step only; drafting never reads it): ledger drafts that are no longer in Gmail are skipped without a Gmail call or a claim.
    presence: getDraftPresence(),
    resumes: existingResumes,
    connections: {
      listFresh: realConnectionsPort.listFresh,
      markMessaged: async (c) => {
        await updateConnection(c.memberId, c.connectionId, { status: "Messaged" });
      },
    },
    drafts: {
      snapshot: async () => new Map([...(await readDraftLedger({ fresh: true })).entries()].map(([k, v]) => [k, { status: v.status, detail: v.detail, gmailDraftId: v.gmailDraftId, ...(v.threadId ? { threadId: v.threadId } : {}) }])),
      markSent: async (m, connectionId) => {
        // The row is only used to carry the other columns over; recordDraft itself re-reads the tab fresh (under the write lock) to find the row.
        const current = (await readDraftLedger()).get(`contact:${connectionId}:${m}`);
        if (current) await recordDraft({ ...current, status: "sent", checkedAt: new Date().toISOString() });
      },
      // Notes WHY an unsent draft cannot be sent (or clears the note). Only the ledger row's note changes; the draft in Gmail is never touched.
      setParked: async (m, connectionId, reason) => {
        const current = (await readDraftLedger({ fresh: true })).get(`contact:${connectionId}:${m}`);
        if (current && current.status === "created") await recordDraft({ ...current, detail: withParkedReason(current.detail, reason) });
      },
    },
    allowlist: config.sendAllowlist,
    // Sending every JobSync draft: nothing is skipped as "needs a person", every contact is looked at on every call.
    reviewRecheckEvery: config.sendAllDrafts ? 1 : REVIEW_RECHECK_EVERY,
    relaxContentChecks: config.sendAllDrafts,
    now: () => new Date(),
    timezone,
    ...(deadline ? { deadline } : {}),
  };
}

export function buildRealCycleDeps(config: OutreachConfig = loadOutreachConfig(), env: NodeJS.ProcessEnv = process.env, budgetMs = 44_000): CycleDeps {
  const started = Date.now();
  const sheet = openOutreachSheet(config);
  const timezone = resolveTimezone(env.APP_TIMEZONE);
  const gate: boolean = SENDING_ENABLED;
  return {
    config,
    sheet,
    gate,
    notify: async (payload, key) => ((await notifyEveryone(payload, key)).status === "unreadable" ? "retry" : "done"),
    // The send step is only built when the compile-time gate is open. In the shipped state this is undefined.
    ...(gate
      ? {
          send: async (opts) => {
            return runSendStep(buildRealSendDeps(config, sheet, timezone, started + (opts?.sendFirst ? SEND_FIRST_SLICE_MS : SEND_SLICE_MS)));
          },
        }
      : {}),
    connections: realConnectionsPort,
    // The sidebar's Outreach Import switch, read fresh from this cycle's own Outreach State tab on every check.
    importSwitch: async () => (await readImportSwitch(sheet)).on,
    completePasted: () => completePastedConnections(),
    gmailHealth: {
      accounts: async () => (await readGmailAccounts()).map((a) => ({ memberId: a.memberId, status: a.status, connectedAt: a.connectedAt })),
      notifyMember: async (member, payload) => {
        try {
          await notifyMember(member, payload);
          return "done";
        } catch {
          return "retry"; // the subscription list could not be read: try again on a later pass
        }
      },
    },
    parkDraft: async (draftKey, reason) => {
      // recordDraft re-reads the tab fresh under the write lock to find the row; this read only carries the other columns, so a cached one is enough.
      const current = (await readDraftLedger({ allowStaleMs: 20_000 })).get(draftKey);
      if (current && current.status === "created") await recordDraft({ ...current, detail: withParkedReason(current.detail, reason) });
    },
    // Registration of existing drafts and the status sync are bookkeeping: a ledger up to 20 s old is fine (this instance's own writes invalidate it at once).
    ledger: async () => new Map([...(await readDraftLedger({ allowStaleMs: 20_000 })).entries()].map(([k, v]) => [k, { status: v.status, detail: v.detail, gmailDraftId: v.gmailDraftId, ...(v.threadId ? { threadId: v.threadId } : {}) }])),
    connected: async () => {
      const out: MemberId[] = [];
      for (const m of MEMBER_IDS) if (await isGmailConnected(m)) out.push(m);
      return out;
    },
    draft: async (limit) => {
      // Same single-run lock as the Network Finder cron, so two workers never draft the same connection at once.
      const nf = buildRealDeps();
      const at = Date.now();
      if (!(await nf.stores.acquireRunLock(at, 75_000))) return "busy";
      nf.runState = { ...nf.runState, deadline: started + budgetMs };
      try {
        return await runPendingDrafts(nf, { limit });
      } finally {
        await nf.stores.releaseRunLock().catch(() => undefined);
      }
    },
    now: () => new Date(),
    timezone,
    deadline: started + budgetMs - 8_000,
    rateLimitHits: sheetsRateLimitHits,
  };
}

/** Counts only: no names, e-mails or draft text leave the server in a cron response. */
export function summarizeCycle(r: CycleResult) {
  return {
    ran: r.ran,
    mode: r.mode ?? null,
    savedDrafts: r.savedDrafts ?? null,
    pasted: r.pasted ?? null,
    manual: r.manual ?? null,
    existing: r.existing ?? null,
    import: r.import ? { ...r.import } : null,
    drafts: r.drafts ?? null,
    send: r.send ? { ...r.send } : null,
    announced: r.announced ?? null,
    gmail: r.gmail ?? null,
    counters: r.counters ?? null,
    errors: r.errors,
  };
}
