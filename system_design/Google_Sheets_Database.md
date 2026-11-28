# Google Sheets Database

## 1. What it does

All data lives in two Google spreadsheets, accessed with one service account (`GOOGLE_SERVICE_ACCOUNT_EMAIL`, `GOOGLE_PRIVATE_KEY`):

1. **Production "JobSync Database"** (`GOOGLE_SHEETS_SPREADSHEET_ID`) — tabs defined in `TABS` (`src/lib/google-sheets/schema.ts`):
   `Jobs`, `Applications`, `Members`, `Activity`, `PushSubscriptions`, `NotificationLog`, `Connections`, `ChatMessages`, `ChatFiles`,
   `ChatReads`, `CallSignals`, `MemberFiles`, `MemberProjects` (Project Library, see [Project Library](Project_Library.md)), and the Network Finder / Gmail tabs `NF_GmailAccounts`, `NF_Drafts`, `NF_Companies`, `NF_Queue`,
   `NF_State`, `NF_Selections`. Optional tabs/columns degrade gracefully (the feature is off) when missing.
2. **Outreach Database** (`OUTREACH_SPREADSHEET_ID`, must differ from production) — `Master Contacts`, `Priority Contacts` (optional),
   `Added in Outreach Emails` (tracking), `Outreach Daily Counters`, `Outreach State` (locks, milestones, counting start, **the Outreach Import
   switch**), `Outreach Send Ledger`, `Outreach Exclusions` (`src/lib/outreach/types.ts`, headers in `headers.ts`).

## 2. Source files and functions

| File | Functions / role |
|---|---|
| `src/lib/google-sheets/config.ts` | `loadSheetsConfig`, `normalizePrivateKey`, `appTimezone` |
| `src/lib/google-sheets/client.ts` | `createGoogleClient`, `getSheetsClient`, `withRetry`/`backoffMs` (429/5xx back-off), `setSheetsRetryDeadline`, `sheetsRateLimitHits`, `mapGoogleError`, `setSheetsClientForTesting`, `isMemoryBackend` (`SHEETS_TEST_BACKEND`) |
| `src/lib/google-sheets/memory-client.ts` | `memorySheets` (in-memory backend for e2e) |
| `src/lib/google-sheets/schema.ts` | `TABS`, `tableRange`, `rowRange`, `columnLetter`, `optionalHeaders`, `tableWidth` |
| `src/lib/google-sheets/table.ts` | `readTable`, `readTableWithMeta` (header check, short read cache `SHEETS_CACHE_TTL_MS`), `invalidateTableCache(tab)`, `checkTabHeader` |
| `src/lib/google-sheets/read-batcher.ts` | `createReadBatcher` (`BATCH_WINDOW_MS` 8 ms: coalesces reads into one `batchGet`) |
| `src/lib/google-sheets/repositories.ts` | per-tab `read*Located`, `append*`, `update*Row`, `deleteTabRows` |
| `src/lib/google-sheets/rows.ts` | `parse*Row` / `serialize*` for every tab (column order lives here) |
| `src/lib/google-sheets/lock.ts` | `withWriteLock` (in-process mutex for read-check-write sequences; does not coordinate separate instances) |
| `src/lib/google-sheets/ids.ts` | `newId(prefix)` |
| `src/lib/google-sheets/errors.ts` | `SheetsError` (codes → HTTP in `responses.ts`), `DomainError` |
| `src/lib/google-sheets/status-service.ts`, `src/app/api/sheets/status/route.ts` | `checkSheetsStatus` (tab/header health) |
| `src/lib/outreach/sheet.ts` | `OutreachSheet` (all Outreach Database access, incl. `readSetting`/`appendSetting`) |
| `scripts/add-prod-tabs.mts`, `scripts/test-spreadsheet.mts`, `scripts/outreach/*` | one-off tab setup scripts |

## 3–4. Interaction and data flow

Route/page → service (`*-service.ts`) → repository → table cache → client (`batchGet`/`update`/`append`). Writes invalidate the tab's cache.
Sheets has no transactions: cross-instance safety uses ordered appends + re-read (locks, claims, milestones) and write-ahead claims.
Local scripts share Production's read quota (avoid polling the live sheet).

## 5. Where to change it

New column: `TABS` (+ header in the sheet) → `rows.ts` → `types/domain.ts` → service. New tab: `TABS` (mark `optional` if the app must work
without it) → repositories → service. Outreach Database tabs: `outreach/types.ts`, `headers.ts`, `sheet.ts`.

## 6. Affected features

Everything. Header mismatches make the affected tab fail with `schema_invalid` (pages show an error state).

## 7. Safeguards

Header validation on every uncached read; back-off with a retry deadline; production/outreach spreadsheet id guard; optional tabs; no
credentials stored in Sheets except encrypted Gmail refresh tokens.

## 8. Tests

`tests/integration/sheets-services.test.ts`, `sheets-reliability.test.ts`, `sheets-read-budget.test.ts`, `network-finder-sheet-reads.test.ts`;
`tests/unit/rows.test.ts`, `sheets-config-client.test.ts`, `read-batcher.test.ts`. Fakes: `tests/helpers/fake-sheets.ts`, `tests/helpers/outreach.ts`.

```bash
npx vitest run tests/integration/sheets-services.test.ts tests/integration/sheets-reliability.test.ts tests/unit/rows.test.ts
```
