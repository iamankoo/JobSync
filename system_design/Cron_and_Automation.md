# Cron and Automation

## 1. What it does

All background work runs when an external scheduler (**cron-job.org**) calls a protected endpoint; there is no always-on server. Production
(Vercel) uses **`/api/cron/outreach-inline` every 10 minutes** (the "10-minute runner"); each call runs ONE checkpointed outreach cycle as
`after()` background work and answers 202 at once. Every step is idempotent, so an interrupted cycle is simply continued by the next call.

| Endpoint | Auth | What it runs | Status in production |
|---|---|---|---|
| `GET /api/cron/outreach-inline` | Bearer `OUTREACH_CRON_SECRET` | `runOutreachInBackground` → one `runOutreachCycle` (Vercel only: 404 elsewhere) | **active**, every 10 min |
| `GET /api/cron/outreach` | Bearer `OUTREACH_CRON_SECRET` | hands over to the Netlify background function (`dispatchOutreachRunner` → `runOutreachRunner`) | Netlify-only path, not used on Vercel |
| `GET /api/cron/network-finder` | Bearer `NETWORK_FINDER_CRON_SECRET` | `runScheduledCycle` ([Network Finder](Network_Finder_and_Job_Search.md)) | OFF unless `NETWORK_FINDER_ENABLED=true` |
| `GET /api/cron/daily-notifications?slot=` | Bearer `CRON_SECRET` | `runDailyNotifications` | **inactive** (not scheduled) |
| `GET /api/cron/retention` | Bearer `CRON_SECRET` | `planRetention` (dry run) / `runRetention` when `RETENTION_CLEANUP_ENABLED=true` | dry run only |
| `POST /api/cron/outreach-cleanup` | Bearer `OUTREACH_CRON_SECRET` + `OUTREACH_TEST_CLEANUP_BASE` | `cleanupTestArtifacts` (controlled-test leftovers) | inert unless the env is set |

### One outreach cycle (`runOutreachCycle`, `src/lib/outreach/run.ts`)

1. run lock (`acquireLock`, `OUTREACH_LOCK_TTL_MS` 150 s, in the Outreach State tab) — a second call while one runs does nothing;
2. counting start for milestones (`ensureCountingStart`);
3. send-first check (only when sending is enabled — never in production);
4. pasted e-mail-only rows (`completePastedConnections`);
5. manual Connection registration (`registerManualConnections`);
6. adopt existing unsent drafts (`adoptExistingDrafts`, `ADOPT_SLICE_MS`/`ADOPT_BATCH`);
7. send step — **disabled** (`SENDING_ENABLED = false`, result `status: "disabled"`);
8. **import** — Outreach Import switch, manual-first gate, schedule, `runOutreachImport` ([Outreach Import](Outreach_Import.md));
9. **drafts** — `runPendingDrafts` with `OUTREACH_DRAFTS_PER_RUN` (skipped after 8 Sheets 429s); OFF switch = manual Connections only;
10. status sync (`syncTracking`), milestone notifications (`announceConnectionMilestones`), Gmail health (`runGmailHealth`), counters (`computeCounters`/`upsertCounters`);
11. release the lock. Results are logged as `[outreach] {...}` (counts only).

## 2. Source files and functions

| File | Functions / role |
|---|---|
| `src/app/api/cron/*/route.ts` | the endpoints above (constant-time Bearer check via SHA-256 digests) |
| `src/lib/outreach/background.ts` | `runOutreachInBackground`, `CYCLE_BUDGET_MS` 65 s, `RETRY_DEADLINE_MS` 100 s, `HARD_STOP_MS` 110 s |
| `src/lib/outreach/run.ts` | `runOutreachCycle`, `buildRealCycleDeps`, `summarizeCycle`, constants (`SEND_SLICE_MS`, `DRAFT_YIELD_AFTER_RATE_LIMITS` …) |
| `src/lib/outreach/runner.ts`, `dispatch.ts`, `netlify/background-src/outreach-background.ts`, `scripts/build-background.mjs` | the Netlify long-running runner (not used on Vercel) |
| `src/lib/outreach/sheet.ts` | `acquireLock`, `renewLock`, `releaseLock`, `RUN_LOCK_KEY`, `RUNNER_LOCK_KEY` |
| `src/lib/network-finder/run.ts` | `runScheduledCycle`, `withHardDeadline` |
| `src/lib/google-sheets/retention-service.ts`, `src/lib/retention/rules.ts` | `planRetention`, `runRetention`, `RETENTION_DAYS` 30, `MAX_JOBS_PER_RUN` 100 |
| `src/lib/push/daily-run.ts` | `runDailyNotifications` |
| `src/lib/outreach/test-cleanup.ts` | `cleanupTestArtifacts` |

## 3–4. Interaction and data flow

cron-job.org (job for `outreach-inline`) → Vercel function (`maxDuration` 180 s literal in the route) → Sheets (production + Outreach
Database) and Gmail API. Durable state only in Sheets: locks and settings (Outreach State), tracking (`Added in Outreach Emails`), ledgers.

## 5. Where to change it

Cycle order/steps: `runOutreachCycle`. Budgets: `background.ts`. Schedule: in cron-job.org (not in code; do not change without approval).
`maxDuration` must stay a literal in the route file (an imported constant breaks the production build).

## 6. Affected features

Everything automatic: [Outreach Import](Outreach_Import.md), [Drafts](Drafts.md), [Connections](Connections.md) (pasted rows),
[Notifications](Notifications.md), [Gmail Integration](Gmail_Integration.md) (health). Vercel Hobby Active-CPU usage grows with cadence.

## 7. Safeguards

Secrets compared in constant time; `OUTREACH_ENABLED` gate; run lock + TTL; idempotent steps; retry deadline and hard stop; counts-only
responses/logs; sending compile-time disabled; the Outreach Import switch is read fresh each cycle.

## 8. Tests

`tests/unit/outreach/background-execution.test.ts`, `background-runner.test.ts`, `background-function-package.test.ts`, `vercel-inline-route.test.ts`,
`activation-safeguards.test.ts`, `send-first-mode.test.ts`; `tests/integration/outreach-background-runner.test.ts`, `retention.test.ts`,
`daily-notifications.test.ts`, `outreach-import-switch.test.ts`

```bash
npx vitest run tests/unit/outreach/vercel-inline-route.test.ts tests/unit/outreach/background-execution.test.ts tests/integration/outreach-background-runner.test.ts
```
