# JobSync system design

JobSync is a private Next.js 16 (App Router) app for three members (`anni`, `lukky`, `rishii`, see `src/config/members.ts`). There is no
database server: **Google Sheets is the database** (one production spreadsheet + a separate "Outreach Database" spreadsheet), reached with a
Google service account. Background work (importing, drafting) is driven by **cron-job.org** calling protected `/api/cron/*` endpoints.
Gmail is used only to **create drafts** in each member's own mailbox; automatic sending is permanently disabled (`SENDING_ENABLED = false`).

One feature per file. Every path and function name below was checked against the code at the commit that added this folder.

| Feature | What it covers |
|---|---|
| [Authentication](Authentication.md) | Access-code login, signed session cookie, rate limit, `protectedRoute`, the `/` → `/login` redirect |
| [Dashboard](Dashboard.md) | `/dashboard`: welcome, stats, team contribution, Connections stats |
| [Add Job](Addjob.md) | `/add-job`: the Add Job form, `POST /api/jobs`, duplicate-URL protection, "job added" push |
| [All Jobs](All_Jobs.md) | `/all-jobs`: shared job list, filters, edit/delete, per-member Applied toggle |
| [My Applications and Follow-ups](My_Applications_and_Follow_Ups.md) | `/my-applications`, status transitions, the 7-day follow-up question |
| [Analytics](Analytics.md) | `/analytics`: personal charts, activity heat-map, deadlines, e-mails-sent stats |
| [Connections](Connections.md) | `/connections`: the shared Connections list, add/edit/delete form, pasted sheet rows, "Added by JobSync" |
| [Outreach Import](Outreach_Import.md) | Import from the Outreach Database into Connections, **and the sidebar Outreach Import ON/OFF switch** |
| [Drafts](Drafts.md) | The drafting worker (`runPendingDrafts`), manual-first order, the draft ledger, the Gmail Drafts page |
| [Email Composition](Email_Composition.md) | How a draft's subject and body are written (templates, member profiles, company research) |
| [Gmail Integration](Gmail_Integration.md) | Per-member OAuth connect/disconnect, encrypted tokens, draft creation, sending disabled, Gmail health alerts |
| [Resume Mapping](Resume_Mapping.md) | Which of a member's own uploaded PDFs is attached to a draft |
| [Network Finder and Job Search](Network_Finder_and_Job_Search.md) | The Network Finder cron: daily job search, job alerts, sent tracking, (off by default) contact discovery |
| [Group Chat](Group_Chat.md) | `/group-chat`: messages, files, voice notes, audio/video calls |
| [Profile](Profile.md) | `/profile`: Profile Lock password, details, photos, resumes, Gmail card, admin reset |
| [Project Library and Project Keywords](Project_Library.md) | Profile -> My Projects (30 per member), the Connection's Project Keywords (column Q), the deterministic project matcher (not yet used by emails) |
| [Notifications](Notifications.md) | Web Push: per-event pushes, 100-Connection milestones, the (inactive) daily 10 AM / 10 PM slots |
| [Cron and Automation](Cron_and_Automation.md) | Every `/api/cron/*` endpoint, the outreach cycle, locks, budgets, the 10-minute runner |
| [Google Sheets Database](Google_Sheets_Database.md) | Both spreadsheets, every tab, the client/table/cache/lock layers |
| [Deployment and Configuration](Deployment_and_Configuration.md) | Vercel `sync-jobs`, clean-export deploys, every environment variable |

## Where to start for a change

1. Find the feature above and open its file; section **5 ("Where to change it")** lists the exact files/functions.
2. Section **6** lists what else can break. Section **8** lists the tests to run.
3. Shared plumbing (Sheets access, auth wrapper, push) is in [Google Sheets Database](Google_Sheets_Database.md), [Authentication](Authentication.md)
   and [Notifications](Notifications.md).

## Running tests (all features)

```bash
npm run typecheck          # tsc --noEmit
npm run lint               # eslint .
npm test                   # vitest run (unit + integration; in-memory fake Sheets, no network)
npx vitest run <path>      # one file, e.g. npx vitest run tests/integration/outreach-import-switch.test.ts
npm run build              # next build
npm run test:e2e           # Playwright (tests/e2e), needs a dev server / test env
```

The `tests/live/*` and `test:prod-readonly` configurations talk to real Google services; they are not part of `npm test` and must not be
run against production data without the owner's approval.

## Repository layout (short)

```
src/app/(app)/*        signed-in pages (server components that load data via src/lib/pages/load.ts)
src/app/(auth)/login   sign-in page
src/app/api/*          route handlers (member routes use protectedRoute; cron routes use a Bearer secret)
src/components/*       client/server UI components, grouped by feature
src/config/*           static configuration (members, nav, resume map, templates, wording, job boards)
src/lib/google-sheets  the data layer (schema, client, table cache, services)
src/lib/outreach       Outreach Database import, the outreach cycle, (disabled) sending
src/lib/network-finder drafting worker, e-mail composer, job search, providers
src/lib/gmail          OAuth, token store, draft creation, draft ledger, sent counters
src/lib/push           Web Push
netlify/background-src the (former) Netlify background runner entry
tests/{unit,integration,e2e,e2e-isolated,live}
docs/*                 older, topic-based setup docs (still valid for setup steps)
```
