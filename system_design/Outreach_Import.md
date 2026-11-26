# Outreach Import (Outreach Database → Connections) and the Outreach Import ON/OFF switch

## 1. What it does

The **Outreach Database** is a separate Google spreadsheet (`OUTREACH_SPREADSHEET_ID`) holding ~15,000 researched HR/company contacts in the
`Master Contacts` tab (built offline by `scripts/hr-master/*` + `src/lib/hr-master/*`, see `docs/hr-master/README.md`) and an optional
`Priority Contacts` tab. On every runner cycle JobSync imports a bounded number of eligible contacts into the shared production **Connections**
tab, as ordinary Connections, so the drafting worker ([Drafts](Drafts.md)) drafts them like manual ones.

Rules that already existed (unchanged by the switch):
- **Manual first**: while any manual Connection (added in the app or pasted into the sheet) is still waiting for its drafts, the import waits
  (`manualBacklog` in `src/lib/outreach/import-schedule.ts`; gives up holding after `MANUAL_FIRST_MAX_WAIT_MS` = 24 h).
- **Schedule / limits**: rolling-24 h global limit (`DAILY_IMPORT_LIMIT` = 200, `OUTREACH_DAILY_LIMIT` may lower it), `perRun`
  (`OUTREACH_IMPORT_PER_RUN`, default 10), daily start time and batches (`decideImport`, `OUTREACH_IMPORT_DAY_START`, `OUTREACH_IMPORT_BATCH`).
- **Duplicate protection**: a write-ahead claim row per contact in `Added in Outreach Emails`; Connections re-read by normalised e-mail right
  before creation; first-claim-wins and rank-within-limit rules decided from one fresh tracking read; a crashed claim is resumed and linked by
  e-mail, never created twice. Master Contacts rows are never modified.
- An imported Connection's notes start with `Source: Outreach Database <ContactID>` (`connectionInputFor` in `importer.ts`). That line is how the
  app recognises an imported Connection (`isOutreachImportedConnection`, `addedByJobSync`).

### The Outreach Import ON/OFF switch (sidebar, below Gmail Drafts)

| | ON (default; also when never set) | OFF |
|---|---|---|
| New Connections from the Outreach Database | imported as before | **none** (including claims already queued, and mid-cycle) |
| Already imported Connections | unchanged | **unchanged** (not hidden, edited or deleted; still listed) |
| Drafting | manual first, then imported, then Network Finder | **manual Connections only** (form or pasted rows); imported ones are skipped, not touched |
| Manual Connections, 10-minute runner, Gmail, notifications, everything else | unchanged | unchanged |

Switching back ON resumes importing; existing duplicate protection guarantees no Connection is created twice (a claim stopped by OFF stays
`importing` and is completed/linked by e-mail later). Imported Connections skipped while OFF are drafted again once ON.

## 2. Source files and functions

| File | Functions / role |
|---|---|
| `src/lib/outreach/import-switch.ts` | **Switch model**: `IMPORT_SWITCH_KEY` (`setting:outreach-import`), `OUTREACH_IMPORT_NOTE_PREFIX`, `isOutreachImportedConnection`, `parseImportSwitch`, `formatImportSwitch`, `readImportSwitch`, `writeImportSwitch` |
| `src/lib/outreach/import-switch-store.ts` | **Switch real wiring** (server-only): `getOutreachImportSwitch`, `setOutreachImportSwitch`, `importedConnectionsDraftable` (fail closed), `setImportSwitchSheetForTesting` |
| `src/lib/outreach/sheet.ts` | `OutreachSheet.readSetting` / `appendSetting` (append-only, newest row wins), plus the existing `readMaster`, `readPriority`, `readTracking`, `appendTracking`, `updateTracking`, `acquireLock`/`releaseLock`, `getState`/`setState` |
| `src/lib/outreach/open-sheet.ts` | `openOutreachSheet` (refuses the production spreadsheet id); re-exported by `run.ts` |
| `src/app/api/outreach-import/route.ts` | `GET` (current state) and `PUT {on}` (save, read back) — `protectedRoute`, same-origin for PUT, strict zod body |
| `src/components/layout/outreach-import-toggle.tsx` | `OutreachImportToggle` (role="switch", ON/OFF pill, shows only server-confirmed state) |
| `src/components/layout/sidebar.tsx` | renders `<OutreachImportToggle />` right after the `/gmail` (Gmail Drafts) link |
| `src/lib/outreach/run.ts` | `runOutreachCycle` import step: `CycleDeps.importSwitch` checked first; passes `allowed` to the importer; `buildRealCycleDeps` wires `importSwitch: readImportSwitch(sheet)` |
| `src/lib/outreach/importer.ts` | `runOutreachImport` (claims, resume, create, limits), `ImportDeps.allowed` checked **immediately before every `connections.create`**, `connectionInputFor`, `indexConnectionsByEmail` |
| `src/lib/outreach/import-schedule.ts` | `decideImport`, `manualBacklog`, `windowStartOf`, `batchItemDone` |
| `src/lib/outreach/contacts.ts` | `parseMasterRows`, `importEligibility`, `eligibleIdSet`, `firstInDuplicateGroups`, `importOrder`, `roleMapping`, `segmentOf` |
| `src/lib/outreach/priority.ts` | `resolvePriorityContacts` (Priority Contacts tab, imported before the rest) |
| `src/lib/outreach/manual.ts` | `registerManualConnections` (tracking rows for manual Connections; drives manual-first) |
| `src/lib/outreach/types.ts` | tab names (`MASTER_TAB`, `TRACKING_TAB`, `STATE_TAB` …), `DAILY_IMPORT_LIMIT`, `DEFAULT_IMPORT_PER_RUN`, `MAX_IMPORT_ATTEMPTS` |
| `src/lib/outreach/config.ts` | `loadOutreachConfig` (all `OUTREACH_*` env settings) |
| `src/lib/network-finder/pipeline.ts` | `runPendingDrafts`: `PipelineDeps.importedDraftable` drops imported Connections from a pass when OFF |
| `src/lib/network-finder/run.ts` | `buildRealDeps` wires `importedDraftable: importedConnectionsDraftable` (used by both the outreach runner's drafting and the Network Finder cron) |

## 3. How the parts interact

```
Sidebar toggle ──PUT /api/outreach-import──► setOutreachImportSwitch ──appendSetting──► Outreach State tab
                                                                     (row: setting:outreach-import | off|anni | ISO)
cron-job.org (every 10 min) ─► /api/cron/outreach-inline ─► after(runOutreachInBackground) ─► runOutreachCycle
   ├─ pasted rows, manual registration, existing drafts (unchanged, always run)
   ├─ import step:  importSwitch()  ── OFF/unreadable ─► stoppedBecause "switched-off" (nothing read or written)
   │                 └─ ON ─► manual-first ─► decideImport ─► runOutreachImport
   │                                               └─ per contact: claim → re-read Connections → concurrency guard
   │                                                  → allowed() (fresh switch read) → createConnection
   ├─ drafting:  buildRealDeps().importedDraftable → runPendingDrafts (OFF: only manual Connections)
   └─ sync, notifications, Gmail health, counters (unchanged)
```

## 4. Data flow and dependencies

- **Where the switch lives**: the existing `Outreach State` tab (headers `Key | Value | UpdatedAt`) of the Outreach Database spreadsheet.
  Every change **appends** a row `setting:outreach-import | on|<member> or off|<member> | <ISO>`; the **last** row with that key is the value.
  No row = ON. An unrecognised value = OFF. Rows are never updated in place because the run-lock housekeeping in the same tab deletes expired
  lock rows (`acquireLock`), which shifts row numbers; append-only reads are immune to that. Persisted in Sheets ⇒ survives refreshes,
  deployments and restarts. No new database or service.
- **Reads are fresh** (no cache): the cycle reads once when the import step starts, once before each Connection it would create, and the drafting
  pass reads once when an imported Connection is waiting (not at all otherwise). With the switch OFF a cycle costs one extra small read.
- **Concurrency**: cycles never overlap (run lock in the same tab). A switch-off during a running cycle is seen by the pre-create check of the
  next Connection; a claim already written stays `importing` and is not turned into a Connection while OFF. The only window is a Connection whose
  pre-create check had already passed when OFF was saved (milliseconds; that Connection was already being written).
- **Fail closed**: a failed switch read = no import this cycle, and drafting leaves imported Connections for a later pass (manual ones are still
  drafted). `GET/PUT /api/outreach-import` answer 503 `outreach_not_configured` when `OUTREACH_SPREADSHEET_ID` is not set.
- Depends on: Google Sheets client (`src/lib/google-sheets/client.ts`), Connections service (`createConnection`, `readConnectionsLocated`),
  session/auth (`protectedRoute`).

## 5. Where to change it

| Change | Edit |
|---|---|
| What counts as "imported" | `isOutreachImportedConnection` / `OUTREACH_IMPORT_NOTE_PREFIX` (`import-switch.ts`), keep in sync with `connectionInputFor` (`importer.ts`) and `addedByJobSync` (`src/lib/connections/source.ts`) |
| Default when never set, value format | `parseImportSwitch`, `formatImportSwitch` |
| Where it is stored | `readSetting` / `appendSetting` (`sheet.ts`), `import-switch-store.ts` |
| Import behaviour when OFF | the `deps.importSwitch` block at the top of the import step in `runOutreachCycle` (`run.ts`) and the `deps.allowed` check in `runOutreachImport` |
| Drafting behaviour when OFF | the `deps.importedDraftable` line after `allConnections.filter(wanted)` in `runPendingDrafts` |
| The control's look/text | `outreach-import-toggle.tsx`; its position in `sidebar.tsx` |
| API | `src/app/api/outreach-import/route.ts` |
| Import limits / schedule / eligibility | `config.ts`, `import-schedule.ts`, `contacts.ts`, `importer.ts` |

## 6. What else can be affected

- [Drafts](Drafts.md) (drafting order and the OFF filter live in `runPendingDrafts`), [Connections](Connections.md) ("Added by JobSync" label
  uses the same notes prefix), [Cron and Automation](Cron_and_Automation.md) (cycle steps, run lock in the same State tab),
  [Notifications](Notifications.md) (100-Connection milestones count imported Connections too; OFF simply means fewer new ones),
  the counters step (`computeCounters`, "remaining" still counts the Master queue).

## 7. Safeguards and configuration

- `OUTREACH_ENABLED=true` is still required for any cycle (`loadOutreachConfig().enabled`); the switch is an additional, runtime control.
- `openOutreachSheet` refuses `OUTREACH_SPREADSHEET_ID` equal to the production spreadsheet.
- The switch never deletes or edits Connections, tracking rows or Gmail drafts; it only prevents creation/drafting.
- Sending stays disabled regardless (`SENDING_ENABLED = false` in `src/lib/outreach/types.ts`).
- Config: `OUTREACH_SPREADSHEET_ID`, `OUTREACH_DAILY_LIMIT`, `OUTREACH_IMPORT_PER_RUN`, `OUTREACH_IMPORTS_FROM`, `OUTREACH_IMPORT_DAY_START`,
  `OUTREACH_IMPORT_BATCH`, `OUTREACH_OWNER`, `OUTREACH_MASTER_TAB`, `OUTREACH_MANUAL_SINCE`.

## 8. Tests

| Test | Covers |
|---|---|
| `tests/integration/outreach-import-switch.test.ts` | the switch: storage, append-only vs lock deletions, cycle ON/OFF/unreadable, mid-run OFF, queued claims, resume without duplicates, drafting manual-only, API auth/validation/503 |
| `tests/unit/outreach-import-toggle.test.tsx` | sidebar position, ON/OFF labels, toggling, failed save |
| `tests/integration/outreach-import.test.ts` | limits, resume, duplicates, segments |
| `tests/integration/manual-first-import.test.ts`, `tests/integration/import-batch-progression.test.ts`, `tests/integration/priority-import.test.ts` | manual-first, batches, priority tab |
| `tests/unit/outreach/import-schedule.test.ts`, `tests/unit/outreach/rolling-import.test.ts`, `tests/unit/outreach/real-master.test.ts` | schedule and parsing |

```bash
npx vitest run tests/integration/outreach-import-switch.test.ts tests/unit/outreach-import-toggle.test.tsx tests/integration/outreach-import.test.ts tests/integration/manual-first-import.test.ts
```
