# Add Job (`/add-job`)

## 1. What it does

A signed-in member shares a job opportunity with the team. The job is one shared row in the **Jobs** tab; every member then sees it in
[All Jobs](All_Jobs.md) with their own Applied status. Duplicate job URLs are refused. After the row is saved, the other two members get a
"job added" push notification and the add is recorded in the Activity tab (used by [Analytics](Analytics.md)). The page also shows the five most
recent jobs and suggests existing locations.

## 2. Source files and functions

| File | Functions / role |
|---|---|
| `src/app/(app)/add-job/page.tsx` | `AddJobPage` (server): `loadForMember(listJobsForMember)`, passes `recentJobs` (first 5, per-member status stripped), `locations` (`distinctValues`), `timeZone` |
| `src/app/(app)/add-job/loading.tsx` | loading skeleton |
| `src/components/jobs/add-job-form.tsx` | `AddJobForm`: wraps `JobForm` with `submit={createJobRequest}` and the recent-jobs list |
| `src/components/jobs/job-form.tsx` | `JobForm` (shared by Add and Edit), `validateJobForm` (client-side checks), `valuesFromJob`; handles `409 duplicate_url` |
| `src/lib/client/api.ts` | `createJobRequest` → `POST /api/jobs` (via `apiRequest`, never throws) |
| `src/app/api/jobs/route.ts` | `POST`: `protectedRoute(..., { mutates: true })`, `createJobSchema.parse(readJsonBody(req))`, `createJob(memberId, input)` → 201. `GET`: `listJobsForMember` |
| `src/lib/validation/jobs.ts` | `createJobSchema` (strict: company ≤120, jobRole ≤160, jobType enum, optional workMode/experience/stipendSalary, location ≤120, http(s) jobUrl, optional ISO deadline, description ≤5000) |
| `src/types/domain.ts` | `JOB_TYPES` (Internship, Full-time, Part-time, Contract), `WORK_MODES` (Remote, Hybrid, On-site), `Job` |
| `src/config/job-options.ts` | `EXPERIENCE_LEVELS`, `DESCRIPTION_MAX` |
| `src/lib/google-sheets/jobs-service.ts` | `createJob(memberId, input, now, { notify })`: `normalizeJobUrl`, duplicate check + `appendJob` inside `withWriteLock`, then `notifyJobAdded`, `recordActivity(…, "job_added")` |
| `src/lib/utils/url.ts` | `normalizeJobUrl`, `parseHttpUrl`, `MAX_URL_LENGTH` |
| `src/lib/google-sheets/repositories.ts` | `readJobs`, `appendJob` |
| `src/lib/google-sheets/rows.ts` | `serializeJob` / `parseJobRow` (column order) |
| `src/lib/google-sheets/ids.ts` | `newId("job")` |
| `src/lib/push/notify.ts` | `notifyJobAdded` (after the response, never fails the save) |
| `src/lib/google-sheets/activity-service.ts` | `recordActivity` |

## 3. How frontend, backend and Sheets interact

```
AddJobForm/JobForm (client) ─validateJobForm─► createJobRequest ─POST /api/jobs─► protectedRoute (same-origin, session, active member)
  ─► createJobSchema ─► createJob ─withWriteLock─► readJobs(fresh) duplicate check ─► appendJob (Jobs tab)
  ─► notifyJobAdded (push to the other two) ─► recordActivity (Activity tab) ─► 201 { data: Job }
```
No cron job is involved. The Network Finder's daily job search also calls `createJob` (with `notify: false` and a batch summary instead);
see [Network Finder and Job Search](Network_Finder_and_Job_Search.md).

## 4. Data flow and dependencies

- Jobs tab columns: `JobID, Company, JobRole, JobType, WorkMode, Experience, StipendSalary, Location, JobURL, Deadline, Description, AddedBy, AddedAt`
  (`TABS.jobs` in `src/lib/google-sheets/schema.ts`).
- `AddedBy` is always the session member (never taken from the request). `AddedAt` is an ISO timestamp (`nowIso`).
- Duplicate detection compares `normalizeJobUrl` of the new URL with every stored URL (fresh read, under the write lock); the 409 response
  carries `existingJobId`, `company`, `jobRole` so the form can point to the existing job.
- The table read cache is invalidated per tab after writes (`invalidateTableCache` in `src/lib/google-sheets/table.ts`).

## 5. Where to change it

| Change | Edit |
|---|---|
| A new field | `createJobSchema` (`validation/jobs.ts`), `Job` (`types/domain.ts`), `TABS.jobs.headers` (`schema.ts`), `serializeJob`/`parseJobRow` (`rows.ts`), `createJob` (`jobs-service.ts`), `JobForm` + `validateJobForm` + `valuesFromJob` (`job-form.tsx`); add the header to the sheet |
| Field limits / allowed values | `createJobSchema`, `JOB_TYPES`/`WORK_MODES`, `EXPERIENCE_LEVELS`, and the client checks in `validateJobForm` |
| Duplicate rule | `createJob` and `normalizeJobUrl` (also used by `updateJob`) |
| Page layout / recent jobs | `add-job/page.tsx`, `add-job-form.tsx` |
| Notification text | `jobAddedPayload` in `src/lib/push/payload.ts` |

## 6. What else can be affected

[All Jobs](All_Jobs.md) and edit (same `JobForm`, same schema), [My Applications](My_Applications_and_Follow_Ups.md) (applications reference
`JobID`), [Dashboard](Dashboard.md)/[Analytics](Analytics.md) (job counts, `job_added` activity), [Notifications](Notifications.md),
the Network Finder job search (calls `createJob`), retention (`src/lib/google-sheets/retention-service.ts` deletes jobs older than 30 days only
when `RETENTION_CLEANUP_ENABLED=true`).

## 7. Safeguards and configuration

- `protectedRoute`: same-origin check for POST, valid session, member must be Active (Members tab).
- Strict schema (unknown keys rejected), body size limit `MAX_BODY_BYTES` (16 KB) in `readJsonBody`.
- Write lock prevents two simultaneous adds of the same URL.
- Push failures never fail the save.

## 8. Tests

- `tests/unit/add-job-form.test.tsx` (form), `tests/unit/validation.test.ts` (schema), `tests/unit/url-and-time.test.ts` (URL normalisation)
- `tests/integration/job-routes.test.ts`, `tests/integration/api-routes.test.ts` (POST /api/jobs, auth, duplicates)
- `tests/integration/sheets-services.test.ts` (jobs service), `tests/integration/push-notifications.test.ts` (job-added push)
- e2e: `tests/e2e/pages.spec.ts`, `tests/e2e-isolated/workflow.spec.ts`

```bash
npx vitest run tests/unit/add-job-form.test.tsx tests/integration/job-routes.test.ts tests/integration/api-routes.test.ts
```
