# My Applications and the 7-day follow-up

## 1. What it does

`/my-applications` lists only the signed-in member's own applications with status, stage and notes, and lets them update an application.
Status changes follow `ALLOWED_TRANSITIONS` (e.g. Not Applied → Applied; Applied → In Progress/Interview/Offer/Rejected …). Seven days
(`FOLLOW_UP_AFTER_HOURS` = 168) after applying, a follow-up question pops up (`FollowUpGate`) asking whether the member heard back; "Yes" marks the
stage Shortlisted.

## 2. Source files and functions

| File | Functions / role |
|---|---|
| `src/app/(app)/my-applications/page.tsx` | `MyApplicationsPage`: `loadForMember(listMyApplications)` |
| `src/components/applications/applications-browser.tsx`, `application-update-dialog.tsx` | list and update dialog |
| `src/app/api/applications/route.ts` | `GET` own applications |
| `src/app/api/applications/[jobId]/route.ts` | `PUT` own application (`updateApplicationSchema`, strict: no `memberId`) |
| `src/lib/validation/applications.ts` | `ALLOWED_TRANSITIONS`, `canTransition`, `updateApplicationSchema`, `ID_PATTERN`, `jobIdSchema` |
| `src/lib/google-sheets/applications-service.ts` | `listApplicationsForMember`, `listMyApplications`, `setApplicationStatus` |
| `src/lib/applications/applied-date.ts` | `effectiveAppliedAt` |
| `src/components/follow-up/follow-up-gate.tsx` | the follow-up prompt (due items come from `src/app/(app)/layout.tsx`) |
| `src/app/api/follow-ups/route.ts`, `src/app/api/follow-ups/[jobId]/route.ts` | `GET` due follow-ups, `POST` answer |
| `src/lib/follow-ups/rules.ts` | `evaluateFollowUp`, `followUpDueAt`, `FOLLOW_UP_STATUSES`, `SUPPRESSING_STAGES` |
| `src/lib/follow-ups/progress.ts` | `applyFollowUpAnswer`, `progressLevel`, `progressCategory`, `INTERVIEW_STAGES` |
| `src/lib/google-sheets/follow-up-service.ts` | `getDueFollowUps`, `answerFollowUp` |

## 3–4. Interaction and data flow

Applications tab (optional trailing follow-up columns; without them follow-ups are simply off). Eligibility is computed on the server from
persisted UTC timestamps; the client only sends the answer. Updates record Activity (`application_updated`, `follow_up_answered`).

## 5. Where to change it

Transitions: `ALLOWED_TRANSITIONS`. Follow-up timing/eligibility: `follow-ups/rules.ts`. Answer effects: `applyFollowUpAnswer`. UI: components above.

## 6. Affected features

[All Jobs](All_Jobs.md) (Applied toggle), [Analytics](Analytics.md) and [Dashboard](Dashboard.md) (status counts), [Notifications](Notifications.md) (job applied).

## 7. Safeguards

Identity only from the session; strict bodies; server-side transition checks.

## 8. Tests

`tests/unit/applications-browser.test.tsx`, `tests/unit/follow-up-gate.test.tsx`, `tests/unit/follow-up-rules.test.ts`, `tests/integration/follow-up-service.test.ts`,
`tests/integration/follow-up-routes.test.ts`, `tests/integration/my-applications-service.test.ts`, `tests/integration/applied-at-fallback.test.ts`

```bash
npx vitest run tests/integration/my-applications-service.test.ts tests/integration/follow-up-routes.test.ts
```
