# Dashboard (`/dashboard`)

## 1. What it does

The landing page after sign-in: "Welcome back, <name>", four stat cards (Total Jobs across the team, My Applications, Pending, Team Members),
team contribution (`TeamContribution`), the recent jobs list and a Connections card (`ConnectionsCard`, from `connectionStats`). Data is read server-side for the signed-in member; `AutoRefresh` re-fetches the
page every `AUTO_REFRESH_MS` (30 s) while the tab is visible.

## 2. Source files and functions

| File | Functions / role |
|---|---|
| `src/app/(app)/dashboard/page.tsx` | `DashboardPage`: `loadForMember` → `getDashboardData(m)` + `connectionStats()` in parallel |
| `src/app/(app)/dashboard/loading.tsx` | skeleton |
| `src/components/dashboard/dashboard-view.tsx` | `DashboardView` |
| `src/components/dashboard/stat-card.tsx`, `team-contribution.tsx` | cards and contribution chart |
| `src/lib/google-sheets/insights-service.ts` | `getDashboardData` (Jobs, Applications, Activity reads) |
| `src/lib/analytics/dashboard.ts` | `buildDashboard`, `contributionFor`, `addedDate` |
| `src/lib/google-sheets/connections-service.ts` | `connectionStats` |
| `src/components/layout/auto-refresh.tsx`, `src/config/live.ts` | `AutoRefresh`, `AUTO_REFRESH_MS` (`NEXT_PUBLIC_AUTO_REFRESH_MS`) |
| `src/components/charts/*` | shared chart components |

## 3–4. Interaction and data flow

Server component only (no own API). Reads Jobs, Applications, Activity, Connections tabs through the cached table layer
([Google Sheets Database](Google_Sheets_Database.md)); `buildDashboard` is a pure function over those rows.

## 5. Where to change it

Numbers/definitions: `buildDashboard` (`analytics/dashboard.ts`); data loaded: `getDashboardData`; layout: `dashboard-view.tsx`.

## 6. Affected features

Shares `src/lib/analytics/*` and charts with [Analytics](Analytics.md); `connectionStats` is also used by Connections.

## 7. Safeguards

Only the signed-in member's own applications are included; read failures show an error state, never partial data.

## 8. Tests

`tests/unit/dashboard-analytics-views.test.tsx`, `tests/unit/charts.test.tsx`, `tests/unit/auto-refresh.test.tsx`, `tests/integration/insights-service.test.ts`,
`tests/integration/profile-dashboard-analytics.test.ts`

```bash
npx vitest run tests/unit/dashboard-analytics-views.test.tsx tests/integration/insights-service.test.ts
```
