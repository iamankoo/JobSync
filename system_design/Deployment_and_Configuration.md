# Deployment and Configuration

## 1. What it does

Production runs on **Vercel**, project **`sync-jobs`** under the **`lukkydiwans-projects`** scope (https://sync-jobs.vercel.app), deployed from
a **clean `git archive` export** of the released commit using Lakshya's Vercel CLI configuration. The GitHub repository of record is
`https://github.com/lukkydiwan/JobSync` (push with the explicit URL). Framework detection only (`vercel.json`: `"framework": "nextjs"`).
The scheduler is cron-job.org (see [Cron and Automation](Cron_and_Automation.md)). Netlify files (`netlify.toml`, `netlify/`,
`build:netlify`) remain from an earlier host and are not used by the Vercel deployment.

## 2. Files

| File | Role |
|---|---|
| `next.config.ts` | `/` → `/login` redirect, security headers, `sw.js` no-cache, `distDir` override for e2e |
| `vercel.json` | framework only |
| `package.json` | scripts: `dev`, `build`, `start`, `lint`, `typecheck`, `test`, `test:e2e`, `test:live`, `test:prod-readonly`, `test:e2e:isolated`, `build:netlify` |
| `.vercel/project.json` (not committed) | project link used by the export deploy |
| `docs/deployment/vercel.md`, `docs/deployment/README.md`, `docs/setup/README.md` | setup details |
| `summary.md` | the running handoff log (deploy ids, open items) |

## 3. Release procedure (owner's standing rules)

1. Branch from the **currently deployed** commit; commits authored and committed by **Aniket Raj** (the configured git identity), no AI
   co-author trailers; never rewrite history. Show identity, status, staged diff and message before each commit; separate approval for push and deploy.
2. `npm run typecheck && npm run lint && npm test && npm run build` (a real `node_modules` is needed for `next build`).
3. Push to `https://github.com/lukkydiwan/JobSync.git` only (the local `origin` is a different repository — never push there).
4. Deploy: `git archive <commit>` → extract to an empty folder → copy `.vercel/project.json` → `vercel deploy --prod --yes --global-config <Lakshya's config dir> --scope lukkydiwans-projects`.
   Git-triggered deploys of other authors' commits are blocked on Hobby (an extra Preview per push is expected).
5. Verify the deployment is READY and aliased (`vercel inspect sync-jobs.vercel.app`), then check `vercel logs --query "outreach-inline"`.
   Rollback: `vercel promote <previous deployment>` / alias back.

## 4. Environment variables (names only; values live in Vercel)

| Area | Variables |
|---|---|
| Sheets | `GOOGLE_SHEETS_SPREADSHEET_ID`, `GOOGLE_SERVICE_ACCOUNT_EMAIL`, `GOOGLE_PRIVATE_KEY`, `APP_TIMEZONE`, `SHEETS_CACHE_TTL_MS`, `SHEETS_TEST_BACKEND` (tests) |
| Auth | `SESSION_SECRET`, `SESSION_MAX_AGE_SECONDS`, `ACCESS_CODE_ANNI`, `ACCESS_CODE_LUKKY`, `ACCESS_CODE_RISHII`, `PROFILE_RECOVERY_ANSWER_HASH` |
| Gmail | `GOOGLE_OAUTH_CLIENT_ID`, `GOOGLE_OAUTH_CLIENT_SECRET`, `GOOGLE_OAUTH_REDIRECT_URI`, `GMAIL_TOKEN_ENCRYPTION_KEY`, `GMAIL_TRACK_SENT` |
| Push | `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT`, `NEXT_PUBLIC_AUTO_REFRESH_MS` |
| Cron secrets | `OUTREACH_CRON_SECRET`, `NETWORK_FINDER_CRON_SECRET`, `CRON_SECRET` |
| Outreach | `OUTREACH_ENABLED`, `OUTREACH_SPREADSHEET_ID`, `OUTREACH_DAILY_LIMIT`, `OUTREACH_IMPORT_PER_RUN`, `OUTREACH_DRAFTS_PER_RUN`, `OUTREACH_IMPORTS_FROM`, `OUTREACH_IMPORT_DAY_START`, `OUTREACH_IMPORT_BATCH`, `OUTREACH_MASTER_TAB`, `OUTREACH_OWNER`, `OUTREACH_MANUAL_SINCE`, `OUTREACH_COUNT_MANUAL_IDS`, `OUTREACH_SEND_ONLY_TO`, `OUTREACH_SEND_ALL_DRAFTS`, `OUTREACH_SEND_FIRST_AT`, `OUTREACH_CYCLE_INTERVAL_S`, `OUTREACH_BACKGROUND_URL`, `OUTREACH_TEST_CLEANUP_BASE` |
| Network Finder | `NETWORK_FINDER_ENABLED`, `NETWORK_FINDER_CONNECTION_DISCOVERY`, `NETWORK_FINDER_CONTACT_OWNER`, `NETWORK_FINDER_JOB_OWNER`, `NETWORK_FINDER_BATCH_SIZE`, `NETWORK_FINDER_PEOPLE_PER_COMPANY`, `NETWORK_FINDER_MAX_COMPANIES_PER_TICK`, `NETWORK_FINDER_JOB_RECHECK_HOURS`, `NETWORK_FINDER_DAILY_INTERNSHIPS`, `NETWORK_FINDER_DAILY_FULL_TIME`, `NETWORK_FINDER_CONTACT_LIMIT`, `DRAFT_DELAY_MINUTES`, `APOLLO_ENABLED_ACCOUNTS`, `APOLLO_DAILY_LIMIT`, `APOLLO_PER_MINUTE_LIMIT`, `NEMOTRON_API_KEY`, `NEMOTRON_BASE_URL`, `NEMOTRON_MODEL`, `NEMOTRON_MAX_RPM`, `NEMOTRON_THINKING` |
| Retention / misc | `RETENTION_CLEANUP_ENABLED`, `LEGAL_CONTACT_EMAIL`, `TEST_SEED_KEY` |

The **Outreach Import switch is not an environment variable**: it is runtime state in the Outreach State tab, changed from the sidebar.

## 5. Where to change it

Settings: Vercel project env (needs approval for production changes); runtime defaults: the `load*Config` functions
(`outreach/config.ts`, `network-finder/config.ts`, `gmail/config.ts`, `push/config.ts`, `google-sheets/config.ts`).

## 6. Affected features

All. A wrong spreadsheet id or missing secret disables the related feature (endpoints answer 503 rather than act).

## 7. Safeguards

No secrets in the repository; cron endpoints fail closed without their secret; `SENDING_ENABLED` is compile-time false; the Hobby plan's
limits (function duration, Active CPU) apply — do not upgrade or add paid services.

## 8. Tests

The whole suite (`npm test`), `npm run typecheck`, `npm run lint`, `npm run build`. Route-segment literal guard: `tests/unit/outreach/vercel-inline-route.test.ts`.
