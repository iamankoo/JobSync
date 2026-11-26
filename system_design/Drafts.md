# Drafts (automatic Gmail drafts + the Gmail Drafts page)

## 1. What it does

For every Connection with an e-mail and status `Not Connected`, JobSync creates **one draft in each of the three members' own Gmail**
(drafts only; nothing is ever sent automatically). The **Gmail Drafts** page (`/gmail`, sidebar "Gmail Drafts") shows who has Gmail connected
and the signed-in member's own drafts (Drafted / Sent).

Order inside one drafting pass (`runPendingDrafts`): **manual Connections first** (form or pasted), then **Outreach Database imports**, then
**Network Finder** contacts; within a group the oldest first; a Connection whose last attempt failed waits behind untried ones. A new
Connection waits `DRAFT_DELAY_MS` (10 min, `DRAFT_DELAY_MINUTES`) after its CreatedAt. Manual Connections never age out; Network Finder ones
only within 3 days. There is **no cap** on unsent drafts. When the sidebar **Outreach Import** switch is OFF, imported Connections are left
out of the pass (see [Outreach Import](Outreach_Import.md)).

## 2. Source files and functions

| File | Functions / role |
|---|---|
| `src/lib/network-finder/pipeline.ts` | `runPendingDrafts(deps, { days, manualDays, limit, manualOnly })`, `draftForContact`, `createSelectionDrafts`, `DRAFT_DELAY_MS`, `PipelineDeps.importedDraftable` |
| `src/lib/network-finder/draft-fanout.ts` | `distributeDrafts` (per member: skip if drafted, skip+record if not connected, compose, create, record), `draftKey` |
| `src/lib/network-finder/gateways.ts` | `existingDraftDeps` (real `createDraftFor`, `isGmailConnected`, ledger via `readDraftLedger`/`recordDraft`), `existingConnections`, `existingResumes` |
| `src/lib/network-finder/run.ts` | `buildRealDeps` (wires the above + `importedDraftable`), `runScheduledCycle` (Network Finder cron: `runPendingDrafts(deps, { limit: 2 })`) |
| `src/lib/outreach/run.ts` | `buildRealCycleDeps().draft(limit)` → run lock `acquireRunLock` → `runPendingDrafts(nf, { limit })` with `config.draftsPerRun` (`OUTREACH_DRAFTS_PER_RUN`) |
| `src/lib/gmail/drafts.ts` | `createDraftFor`, `buildRawMessage`, `accessFor`, `isGmailConnected`, `checkDraftState` |
| `src/lib/gmail/store.ts` | `readDraftLedger`, `recordDraft` (NF_Drafts tab) |
| `src/lib/gmail/draft-flags.ts` | review/parked markers in ledger detail (`hasReviewFlag`, `withParkedReason`) |
| `src/lib/outreach/sync.ts` | `syncTracking`, `deriveProcessing` (tracking `processing` from the ledger; drives manual-first) |
| `src/app/(app)/gmail/page.tsx` | `GmailPage`: `gmailOverview` + `draftsWithSent` |
| `src/components/gmail/gmail-connect.tsx` | the page UI |
| `src/lib/gmail/draft-list.ts`, `src/lib/gmail/sent-counter.ts` | `draftListFor`, `buildDraftList`, `draftsWithSent`, `countersFor` |
| `src/app/api/gmail/counters/route.ts` | `GET` counters for the page |
| `src/app/(app)/gmail/loading.tsx` | skeleton |

## 3. Interaction

```
cron-job.org ─► /api/cron/outreach-inline ─► runOutreachCycle … drafts step ─► runPendingDrafts
   └─► for each pending Connection (limit = OUTREACH_DRAFTS_PER_RUN): draftForContact ─► distributeDrafts
          └─► per member: ledger.get → compose (Email Composition) → createDraftFor (Gmail API drafts.create) → recordDraft (NF_Drafts)
/gmail page ─► gmailOverview + draftsWithSent (reads NF_GmailAccounts, NF_Drafts, Outreach Send Ledger)
```

## 4. Data flow

- Ledger `NF_Drafts`: `DraftKey (contact:<id>:<member>), MemberID, ItemType, ItemID, GmailDraftID, Status (created|sent|skipped_unauthorized|failed), CreatedAt, Detail, ThreadID, CheckedAt`.
- `created`/`sent` = done for that mailbox; `skipped_unauthorized` is retried after the member reconnects; `failed` stays retryable.
- A recipient who already has a pending/sent draft from a member under another Connection never gets a second one (`drafted` map).
- One drafting pass per call; the snapshot keeps ledger reads to one per pass.

## 5. Where to change it

| Change | Edit |
|---|---|
| Which Connections are drafted / order | `wanted`, `origin` and the sort in `runPendingDrafts` |
| Delay | `DRAFT_DELAY_MS` / `DRAFT_DELAY_MINUTES` (`network-finder/config.ts`) |
| Drafts per cycle | `OUTREACH_DRAFTS_PER_RUN` (`outreach/config.ts`, 1–10, default 2) — production setting, needs approval |
| Per-member fan-out rules | `distributeDrafts` |
| Draft content | [Email Composition](Email_Composition.md); attachment: [Resume Mapping](Resume_Mapping.md) |
| Gmail Drafts page | `gmail/page.tsx`, `gmail-connect.tsx`, `draft-list.ts`, `sent-counter.ts` |

## 6. Affected features

[Outreach Import](Outreach_Import.md) (manual-first gate uses the tracking `processing` derived from this ledger; the switch filter lives here),
[Connections](Connections.md) (per-row draft status), [Gmail Integration](Gmail_Integration.md), [Analytics](Analytics.md) (e-mails-sent stats),
[Network Finder](Network_Finder_and_Job_Search.md) (same worker).

## 7. Safeguards

Drafts only (`SENDING_ENABLED = false`; `sendDraftFor` throws `AutoSendDisabledError`); a single run lock across the outreach runner and the
Network Finder cron (`acquireRunLock`, 75 s) so two workers never draft the same Connection; the ledger makes retries idempotent; drafting yields
after `DRAFT_YIELD_AFTER_RATE_LIMITS` (8) Sheets 429s in one cycle; time budget `DRAFT_TIME_MS` per contact.

## 8. Tests

- `tests/integration/connection-drafts.test.ts`, `manual-connection-role-drafts.test.ts`, `six-field-connection-drafts.test.ts`, `network-finder-gmail.test.ts`, `network-finder-personalised-drafts.test.ts`, `gmail-drafts.test.ts`, `gmail-draft-list.test.ts`, `drafts-page-performance.test.ts`, `existing-drafts-drain.test.ts`, `outreach-import-switch.test.ts` (OFF = manual only)
- `tests/unit/outreach/draft-delay-and-member-queues.test.ts`, `manual-connections-priority.test.ts`, `no-unsent-draft-cap.test.ts`, `empty-drafts-folder.test.ts`, `tests/unit/gmail-counters-ui.test.tsx`

```bash
npx vitest run tests/integration/connection-drafts.test.ts tests/unit/outreach/manual-connections-priority.test.ts tests/unit/outreach/no-unsent-draft-cap.test.ts
```
