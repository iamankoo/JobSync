# All Jobs (`/all-jobs`): browse, filter, edit, delete, mark Applied

## 1. What it does

The shared job list (every member's jobs) with search (`?q=`), filters, sorting, pagination, deadline tones and a per-member Applied toggle.
`?job=<JobID>` opens one job's details (used by notification links). Only the member who added a job, or the administrator, can edit or delete it.
Adding is described in [Add Job](Addjob.md).

## 2. Source files and functions

| File | Functions / role |
|---|---|
| `src/app/(app)/all-jobs/page.tsx` | `AllJobsPage`: `loadForMember(listJobsForMember)`, validates `?job` with `ID_PATTERN` |
| `src/components/jobs/jobs-browser.tsx` | list, filters, sorting, dialogs |
| `src/components/jobs/filter-bar.tsx`, `sortable-th.tsx`, `deadline-text.tsx`, `status-toggle.tsx`, `job-details-dialog.tsx`, `edit-job-dialog.tsx`, `delete-job-dialog.tsx`, `job-form.tsx` | UI pieces |
| `src/lib/jobs/query.ts` | `filterByJobFields`, `matchesQuery`, `distinctValues`, `compareOptional`, `paginate` (`PAGE_SIZE`), `pageWindow`, `deadlineTone`, `daysUntil`, `formatDisplayDate` |
| `src/lib/jobs/stats.ts` | `isApplied` |
| `src/app/api/jobs/route.ts` | `GET` list (with `skippedRows`), `POST` add |
| `src/app/api/jobs/[jobId]/route.ts` | `PUT` edit / `DELETE` |
| `src/lib/client/api.ts` | `updateJobRequest`, `deleteJobRequest`, `updateApplication` |
| `src/lib/google-sheets/jobs-service.ts` | `listJobsForMember`, `updateJob` (owner/admin; URL must stay unique), `deleteJob` (also removes application rows) |
| `src/lib/google-sheets/applications-service.ts` | `setApplicationStatus` (the Applied toggle) |
| `src/lib/google-sheets/activity-service.ts` | `recordActivity`, `scrubDeletedJobReferences` |

## 3–4. Interaction and data flow

Jobs tab (shared) + Applications tab (one row per job × member: `JobID, MemberID, Status, AppliedAt, ApplicationStage, Notes, LastUpdated`).
Marking Applied pushes "job applied" to the others (`notifyJobApplied`). Malformed sheet rows are skipped and counted (`skippedRows`).

## 5. Where to change it

Filters/sort/paging: `lib/jobs/query.ts`, `jobs-browser.tsx`. Edit/delete rules: `updateJob`/`deleteJob`. Status rules: `ALLOWED_TRANSITIONS`
(`src/lib/validation/applications.ts`).

## 6. Affected features

[My Applications](My_Applications_and_Follow_Ups.md), [Dashboard](Dashboard.md), [Analytics](Analytics.md), [Notifications](Notifications.md), retention.

## 7. Safeguards

Owner/admin checks on the server against stored `AddedBy`; JobID/AddedBy/AddedAt immutable; write lock; strict schemas.

## 8. Tests

`tests/unit/jobs-browser.test.tsx`, `tests/unit/jobs-edit-delete.test.tsx`, `tests/unit/jobs-query.test.ts`, `tests/integration/job-edit-delete.test.ts`,
`tests/integration/job-routes.test.ts`, `tests/integration/admin-permissions.test.ts`

```bash
npx vitest run tests/unit/jobs-browser.test.tsx tests/integration/job-edit-delete.test.ts
```
