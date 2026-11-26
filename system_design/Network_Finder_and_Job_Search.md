# Network Finder and the daily job search

## 1. What it does

The Network Finder is a scheduled worker (`/api/cron/network-finder`, OFF unless `NETWORK_FINDER_ENABLED=true`). Each call, in order:
1. one drafting pass (`runPendingDrafts(deps, { limit: 2 })` — the same worker the outreach runner uses, see [Drafts](Drafts.md));
2. company → people → Connections discovery in batch windows (`runBatchTick`) — **OFF by default** (`NETWORK_FINDER_CONNECTION_DISCOVERY`);
3. the **daily job search** (`runDailyJobSearch`): reads official ATS boards (`SEED_BOARDS`) and public sources, keeps jobs that pass the
   eligibility rules (region, pay, education, recency windows), saves up to 15 internships + 15 full-time per day (`NETWORK_FINDER_DAILY_*`) as
   Jobs owned by `NETWORK_FINDER_JOB_OWNER` (default `anni`);
4. new-job alerts (`flushJobAlerts`), sent-draft tracking (`runSentTracking`), re-checks of known companies (`recheckCompanyJobs`).

## 2. Source files and functions

| File | Functions / role |
|---|---|
| `src/app/api/cron/network-finder/route.ts` | `GET` (Bearer `NETWORK_FINDER_CRON_SECRET`, `HARD_STOP_MS` 55 s, `maxDuration` 60) |
| `src/lib/network-finder/run.ts` | `runScheduledCycle`, `buildRealDeps`, `withHardDeadline`, `summarizeCycle`, `funnelCounts`, `RUN_BUDGET_MS`, `RUN_LOCK_TTL_MS` |
| `src/lib/network-finder/pipeline.ts` | `runPendingDrafts`, `runBatchTick`, `discoverCompanies`, `processCompany`, `runDailyJobSearch`, `recheckCompanyJobs` |
| `src/lib/network-finder/config.ts` | `loadNetworkFinderConfig` |
| `src/lib/network-finder/job-eligibility.ts`, `job-education.ts`, `job-recency.ts`, `job-allocation.ts`, `roles.ts`, `geo.ts` | `evaluateJob`, `evaluateEducation`, `RECENCY_WINDOWS`, `allocate`, `pickJobForMember`, `TARGET_ROLES`, `countryFromLocation` |
| `src/lib/network-finder/job-alerts.ts` | `queueJobAlert`, `flushJobAlerts` |
| `src/lib/network-finder/sent-tracker.ts` | `runSentTracking` |
| `src/lib/network-finder/providers/*` | job boards (`createCompanyBoardSource`, RemoteOK, Arbeitnow, Himalayas), public sources (HN hiring, RemoteInTech), Apollo (optional), Nemotron, website contacts |
| `src/lib/network-finder/sheets-stores.ts` | `createSheetsStores` (NF_Queue, NF_Companies, NF_State, NF_Selections, run lock) |
| `src/lib/network-finder/gateways.ts` | `existingJobs`, `existingConnections`, `existingDraftDeps`, `teamNotifier`, `existingSentTrackerDeps` |
| `src/config/job-boards.ts` | `SEED_BOARDS`, `boardUrl` |

## 3–4. Interaction and data flow

cron-job.org → route → `runScheduledCycle` (run lock shared with outreach drafting) → Sheets (Jobs, Connections, NF_* tabs) + public HTTP
(`PoliteFetcher`, 1 request/second/site, robots.txt). Never sends e-mail. The Outreach Import switch also applies to this cron's drafting pass
(`importedDraftable`).

## 5. Where to change it

Job rules: `job-eligibility.ts`, `job-recency.ts`, `job-education.ts`; daily targets: env `NETWORK_FINDER_DAILY_INTERNSHIPS` / `_FULL_TIME`;
sources: `config/job-boards.ts`, `providers/*`; step order/budget: `runScheduledCycle`.

## 6. Affected features

[Add Job](Addjob.md)/[All Jobs](All_Jobs.md) (jobs it saves), [Drafts](Drafts.md) (shared drafting worker and run lock), [Notifications](Notifications.md) (job alerts).

## 7. Safeguards

OFF by default; Bearer secret; hard deadline; durable queue; dedupe indexes (`ConnectionIndex`, `JobIndex`); counts-only responses.

## 8. Tests

`tests/integration/network-finder-*.test.ts` (pipeline, free, gmail, daily-jobs, reliability, sheet-reads, personalised-drafts), `tests/integration/job-alerts.test.ts`,
`himalayas-internships.test.ts`, `job-board-content.test.ts`, `progressive-windows.test.ts`, `stuck-contacts.test.ts`; `tests/unit/network-finder*.test.ts`,
`tests/unit/job-eligibility.test.ts`, `tests/unit/job-rules-2027.test.ts`

```bash
npx vitest run tests/integration/network-finder-pipeline.test.ts tests/unit/job-eligibility.test.ts
```
