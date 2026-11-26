# Analytics (`/analytics`)

## 1. What it does

Personal insights for the signed-in member: application funnel and response rates over date windows, trends, an activity heat-map and work
streak (from the Activity tab), upcoming deadlines, and team e-mails-sent statistics.

## 2. Source files and functions

| File | Functions / role |
|---|---|
| `src/app/(app)/analytics/page.tsx` | `AnalyticsPage`: `getAnalyticsSource(m)` + `emailsSentStats()` |
| `src/components/analytics/analytics-view.tsx`, `activity-panel.tsx`, `deadlines-panel.tsx` | UI |
| `src/components/charts/*` | `bar-chart`, `donut-chart`, `hbar-list`, `heatmap`, `ring-gauge`, `sparkline`, `trend-chart`, `colors.ts` |
| `src/lib/analytics/analytics.ts` | `computeAnalytics`, `windowFor`, `changeOf`, `TRACKED_STATUSES`, `RESPONDED_STATUSES` |
| `src/lib/analytics/activity.ts` | `buildActivityTimeline`, `workStreak`, `describeDay`, `MEANINGFUL_ACTIONS`, `PRESENCE_ACTIONS`, `AUDIT_ACTIONS` |
| `src/lib/analytics/deadlines.ts` | `classifyDeadline`, `orderDeadlines` |
| `src/lib/analytics/dates.ts` | date helpers |
| `src/lib/google-sheets/insights-service.ts` | `getAnalyticsSource` |
| `src/lib/gmail/sent-stats.ts` | `emailsSentStats` |
| `src/lib/google-sheets/activity-service.ts` | `recordActivity`, `recordVisit` (at most one visit per `VISIT_WINDOW_MS`) |

## 3–4. Interaction and data flow

Server component; pure functions over Jobs, Applications, Activity rows and the draft/send ledgers. Activity rows: `ActivityID, MemberID, Date, Action, JobID, Timestamp`.

## 5. Where to change it

Metric definitions: `analytics.ts`; which actions count: `activity.ts`; deadline buckets: `deadlines.ts`; charts: `components/charts`.

## 6. Affected features

[Dashboard](Dashboard.md) (shared libs), everything that calls `recordActivity` (jobs, applications, follow-ups).

## 7. Safeguards

Own data only; read failures show an error state.

## 8. Tests

`tests/unit/analytics-calc.test.ts`, `tests/unit/activity-deadlines-panels.test.tsx`, `tests/unit/activity-deadlines-retention.test.ts`, `tests/unit/charts.test.tsx`,
`tests/integration/activity-visits.test.ts`, `tests/integration/insights-service.test.ts`, `tests/integration/sent-counter.test.ts`

```bash
npx vitest run tests/unit/analytics-calc.test.ts tests/integration/activity-visits.test.ts
```
