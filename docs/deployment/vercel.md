# Deploying JobSync on Vercel (Hobby)

JobSync keeps Google Sheets as its only database. On Vercel it runs as the normal Next.js app plus ONE checkpointed outreach cycle per cron call. It never sends
e-mail: it imports Connections, creates personalised drafts in each member's own Gmail, and raises the "100 new connections added" notification.

## Platform limits that shaped the design (Vercel Hobby, checked 17 Nov 2026 in the dashboard and docs)

| Limit | Hobby | Consequence |
|---|---|---|
| Function duration | 300 s maximum (also the default) | The ~11-minute Netlify background runner cannot run here. One cycle is 45-90 s, so one cycle per call fits. |
| Vercel cron jobs | once per day at most, per-hour precision; a more frequent schedule FAILS the deployment | Do not use `crons` in `vercel.json`. The external scheduler (cron-job.org) calls the endpoint instead. |
| Provisioned memory | 360 GB-hours per month (2 GB function memory) | A runner alive around the clock (2 GB x 720 h = 1,440 GB-h) exhausts it in about a week. Keep the duty cycle low (see below). |
| Active CPU | 4 CPU-hours per month | Cycles are mostly waiting on Google; measure and adjust the cron interval. |
| Function invocations | 1,000,000 per month | Not a constraint. |
| Exceeding a limit | the feature is blocked until 30 days have passed | This is what happened to the previous Vercel account (HTTP 402). Watch Usage. |

## Architecture

```
cron-job.org (every 10 min) --GET /api/cron/outreach-inline + Bearer--> Vercel function (maxDuration 180)
                                                                  |  answers 202 at once
                                                                  +-- after(): runOutreachInBackground()  (ONE cycle, hard stop 110 s)
                                                                         manual Connections -> import (batches of 50) -> drafts -> notifications
Google Sheets = the only state: run lock, claims, counting start, milestones. A call that finds a live lock does nothing.
```

* No `crons` in `vercel.json`; no second database; Netlify's `/api/cron/outreach` and its background function are untouched.
* `/api/cron/outreach-inline` answers 404 unless Vercel set `VERCEL`, so it can never become a second runner on another host.
* ONE runner at a time is guaranteed by the run lock in the Outreach State tab (shared by every host). Still, switch the cron from Netlify to Vercel
  in a single step (pause the Netlify job, then enable the Vercel one).

### Duty-cycle budget (estimate, to be confirmed on the Usage page)
One cycle ~60 s at 2 GB = 0.033 GB-h. Every 10 minutes = 144 cycles/day = about 4.8 GB-h/day = about 144 GB-h/month (40% of 360). Every 5 minutes would
be about 288 GB-h (80%): too close. Throughput at 10 minutes: 6 drafts (`OUTREACH_DRAFTS_PER_RUN`) and 4 imports (`OUTREACH_IMPORT_PER_RUN`) per call is
864 drafts and 576 imports per day, above the 200/day import limit. If Active CPU runs high, lengthen the interval (15-30 min).

## Environment variables (names only; copy values from the current production host, never into chat or Git)

Required: `GOOGLE_SHEETS_SPREADSHEET_ID`, `GOOGLE_SERVICE_ACCOUNT_EMAIL`, `GOOGLE_PRIVATE_KEY`, `SESSION_SECRET`, `ACCESS_CODE_ANNI`, `ACCESS_CODE_LUKKY`,
`ACCESS_CODE_RISHII`, `APP_TIMEZONE`, `GOOGLE_OAUTH_CLIENT_ID`, `GOOGLE_OAUTH_CLIENT_SECRET`, `GOOGLE_OAUTH_REDIRECT_URI` (new host), `GMAIL_TOKEN_ENCRYPTION_KEY`
(the SAME key, or every stored Gmail token becomes unreadable), `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT`, `CRON_SECRET`,
`OUTREACH_SPREADSHEET_ID`, `OUTREACH_ENABLED`, `OUTREACH_CRON_SECRET`, `OUTREACH_COUNT_MANUAL_IDS`.
Same values as today, as applicable: `SESSION_MAX_AGE_SECONDS`, `SHEETS_CACHE_TTL_MS`, `NEXT_PUBLIC_AUTO_REFRESH_MS`, `LEGAL_CONTACT_EMAIL`,
`PROFILE_RECOVERY_ANSWER_HASH`, `RETENTION_CLEANUP_ENABLED`, `OUTREACH_DRAFTS_PER_RUN`, `OUTREACH_IMPORT_PER_RUN`, `OUTREACH_IMPORT_BATCH`,
`OUTREACH_IMPORT_DAY_START`, `OUTREACH_IMPORTS_FROM`, `OUTREACH_DAILY_LIMIT`, `OUTREACH_MANUAL_SINCE`, `DRAFT_DELAY_MINUTES` (leave unset = 10),
and the Nemotron / Network Finder values the drafting step uses (`NEMOTRON_*`, `NETWORK_FINDER_*`; discovery stays off).
Do NOT set: `GMAIL_TRACK_SENT` (sent-status tracking is intentionally unused), `OUTREACH_BACKGROUND_URL` (Netlify only), `OUTREACH_SEND_*`, `TEST_SEED_KEY`.
`OUTREACH_COUNT_MANUAL_IDS` = `10001,10002,...,10059` (59 IDs).

## Google OAuth
Add `https://<vercel-host>/api/gmail/callback` to the OAuth client's Authorised redirect URIs and set `GOOGLE_OAUTH_REDIRECT_URI` to exactly that value.
Members reconnect Gmail on the new host only if the encryption key or the 7-day "Testing" refresh-token limit requires it.

## Go-live order (each step needs approval)
1. Push the branch to the Vercel-connected repository; create the Vercel project (name `sync-jobs` or `job-sync`) with the variables above.
2. Deploy; verify the site, login, Connections, Gmail status, push notification registration. `OUTREACH_ENABLED=false` until verified.
3. Pause the Netlify cron job; set `OUTREACH_ENABLED=true`; add the cron-job.org job: GET `/api/cron/outreach-inline`, Bearer secret, every 10 minutes.
4. Watch two cycles in the Vercel logs (`[outreach] {...}` lines), then the Usage page after a day.
Rollback: pause the Vercel cron job, re-enable the Netlify one.

## Migration status (verified 17 Nov 2026, evening)

**Overall: PENDING** (the runner and the integrations are live and verified; the items below are still open).

| Area | Status | Evidence |
|---|---|---|
| Hosting | PASS | Lakshya's Hobby project `sync-jobs`, https://sync-jobs.vercel.app, deployed from a clean copy of commit `14c2caf` with the Vercel CLI (git-triggered deploys are blocked on Hobby for commits authored by a different GitHub user). |
| Homepage / login / privacy / terms | PASS | `/` answers 307 to `/login`; `/login`, `/privacy`, `/terms` answer 200. |
| Environment variables | PASS | 34 names in Production; `GMAIL_TRACK_SENT`, `OUTREACH_SEND_*`, `OUTREACH_BACKGROUND_URL` are absent. |
| Google OAuth | PASS | `https://sync-jobs.vercel.app/api/gmail/callback` added to the client's redirect URIs (the three existing ones kept). Google accepts it. |
| Gmail connections | PASS (expires) | All three members reconnected on 17 Nov and map to the right accounts. The OAuth app is in Testing, so each token lasts 7 days: reconnect again around 24 Nov. |
| Sign-in and Sheets | PASS | Member sign-in works; Sheets-backed pages answer 200; no 4xx/5xx in the runtime logs. |
| Old triggers | PASS | The Netlify site is disabled by Netlify (`usage_exceeded`); the old Vercel host answers 402. Neither can run a cycle. |
| Runner | PASS | One cron-job.org job, every 10 minutes, GET `/api/cron/outreach-inline`. First cycles: 89 s, 60 s, 0 errors, no overlap, nothing sent, no duplicate imports or drafts. |
| Automatic sending | PASS | Permanently disabled; no new Send Ledger rows; cycle reports `send: disabled`. |
| 100-Connection milestone | PENDING | Counting started 17 Nov 19:30 UTC; 59 seeded outage rows plus new Connections must reach 100 before the first notification. Not yet observed. |
| Hobby limits | WATCH | Memory and CPU use per cycle must be read from the Usage page after a full day; if Active CPU approaches 4 CPU-hours a month, lengthen the interval. |
| Daily notification jobs | PENDING | On 17 Nov the two cron-job.org jobs (morning / nightly) pointed at the old blocked host `jobsbyarillabs.vercel.app` and failed daily; later the same evening they no longer existed in the cron-job.org account (not deleted by this migration work). They must be (re)created against `https://sync-jobs.vercel.app/api/cron/daily-notifications?slot=morning` (10:00 IST) and `?slot=night` (22:00 IST) with `Authorization: Bearer <CRON_SECRET>`. The endpoint sends each slot at most once per member per day and answers 409 outside the slot's local-time window. |

Manual Connections first: the Outreach Database import is held back while any manual Connection (added in the app, or pasted into the Connections sheet) is still waiting for its drafts, and resumes by itself afterwards (see `manualBacklog` in `src/lib/outreach/import-schedule.ts`).
