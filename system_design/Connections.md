# Connections (`/connections`)

## 1. What it does

A shared list of people the team wants to reach (HR, recruiters, engineers). Every member sees every Connection; only the member who added an
entry (or the administrator, `ADMIN_MEMBER_ID` in `src/config/members.ts`) can edit or delete it. A Connection with an e-mail is drafted
automatically into all three members' Gmail by the runner ([Drafts](Drafts.md)); the save never waits for that.

Connections come from four places:
1. **The Connections form** in the app (manual).
2. **Rows pasted straight into the Connections Google Sheet** (manual). Rows with only an e-mail are completed automatically
   (`completePastedConnections`, see below).
3. **Outreach Database import** (notes start with `Source: Outreach Database`) — see [Outreach Import](Outreach_Import.md).
4. **Network Finder** contact discovery (notes start with `Source: Network Finder`; off by default).

Sources 3 and 4 are shown as "Added by JobSync" (`addedByJobSync`), although a member is still the stored owner.

## 2. Source files and functions

| File | Functions / role |
|---|---|
| `src/app/(app)/connections/page.tsx` | `ConnectionsPage`: `loadForMember(() => listConnections())`; `?connection=<id>` opens one Connection (notification links) |
| `src/components/connections/connections-browser.tsx` | the table (memoised rows), search/filter, open details, add/edit/delete actions |
| `src/components/connections/connection-form.tsx` | add/edit form (six main fields: name, company, e-mail, company URL, role category, Role to Apply) |
| `src/components/connections/role-picker.tsx` | Role category + Role to Apply picker |
| `src/components/connections/connection-details-dialog.tsx`, `connection-status.tsx`, `gmail-draft-status.tsx`, `jobsync-mark.tsx` | details, status chip, per-mailbox draft status, "JobSync" adder mark |
| `src/lib/client/api.ts` | `createConnectionRequest`, `updateConnectionRequest`, `deleteConnectionRequest` |
| `src/app/api/connections/route.ts` | `GET` (shared list), `POST` (`createManualConnectionSchema`, owner = session member) |
| `src/app/api/connections/[connectionId]/route.ts` | `PUT` / `DELETE` (owner or admin only) |
| `src/app/api/connections/[connectionId]/draft/route.ts` | `GET` read-only drafting state (`connectionDraftStatus` in `src/lib/gmail/connection-draft.ts`) |
| `src/lib/validation/connections.ts` | `createConnectionSchema`, `createManualConnectionSchema` (e-mail and company required), `updateConnectionSchema`, `isEmailAddress`, `EMAIL_MAX`, `NOTES_MAX`, `MESSAGE_MAX` |
| `src/lib/connections/apply-role.ts` | `ROLE_CATEGORIES` (SDE, AI/ML, Web D, Data, Other), `ROLE_OPTIONS`, `applyRoleProblem`, `suggestApplyRole` |
| `src/lib/connections/source.ts` | `addedByJobSync`, `JOBSYNC_ADDER_LABEL` |
| `src/lib/google-sheets/connections-service.ts` | `listConnections`, `connectionStats`, `createConnection` (plain append, at most `MAX_PARALLEL_APPENDS` = 4 parallel; then `notifyConnectionAdded`), `updateConnection`, `deleteConnection` (write lock, owner check) |
| `src/lib/google-sheets/pasted-connections.ts` | `completePastedConnections` (run by every outreach cycle; max 25 rows per call), `nameFromEmail` |
| `src/lib/google-sheets/repositories.ts` | `readConnectionsLocated`, `appendConnection`, `updateConnectionRow` |
| `src/lib/google-sheets/rows.ts` | `parseConnectionRow`, `serializeConnection` |

## 3. Frontend / backend / Sheets / jobs

```
ConnectionForm ─POST /api/connections─► createManualConnectionSchema ─► createConnection ─► Connections tab (append) ─► push to the others
Sheet paste (direct) ──────────────────────────────────────────────────► Connections tab
Outreach cycle (every 10 min): completePastedConnections ─► registerManualConnections ─► … ─► runPendingDrafts (drafts for all 3 members)
ConnectionsBrowser ◄── GET /api/connections (listConnections) ; per-row draft state ◄── GET /api/connections/:id/draft
```

## 4. Data flow and dependencies

- Connections tab columns A–L: `ConnectionID, MemberID, Name, Company, Role, ProfileUrl, OtherUrl, Message, Notes, Status, CreatedAt, UpdatedAt`;
  optional M–Q: `Email, CompanyUrl, RoleCategory, ApplyRole, ProjectKeyword` (Q = free-text Project Keywords; see [Project Library](Project_Library.md)) (`TABS.connections`). Status is one of `CONNECTION_STATUSES` (`Not Connected`, `Connected`, `Messaged`, `Reply`; `src/types/domain.ts`).
- Gmail drafts are keyed by `contact:<ConnectionID>:<member>` in `NF_Drafts`; the owner, id and CreatedAt never change on edit, so drafts are
  never repeated.
- Pasted rows: a row with an EMPTY ConnectionID and a valid e-mail gets a new id, the owner of the nearest valid Connection above, a name from
  `first.last@` (else "Hiring Team"), `Not Connected`, timestamps; only empty cells are filled. Rows with an id but missing required cells are
  skipped (logged as "row issue(s)").

## 5. Where to change it

| Change | Edit |
|---|---|
| Form fields / validation | `connection-form.tsx`, `role-picker.tsx`, `validation/connections.ts`, `apply-role.ts` |
| A new column | `TABS.connections` (`schema.ts`), `rows.ts`, `Connection` (`types/domain.ts`), `connections-service.ts`, form + browser |
| Edit/delete permissions | `updateConnection` / `deleteConnection` (`NOT_OWNER`) |
| Pasted-row completion | `completePastedConnections` |
| "Added by JobSync" | `addedByJobSync` (`source.ts`) |

## 6. What else can be affected

[Drafts](Drafts.md) (what is drafted and in which order: `runPendingDrafts` reads Connections), [Outreach Import](Outreach_Import.md)
(e-mail de-duplication against Connections, imported-notes prefix), [Email Composition](Email_Composition.md) (role/notes feed the draft),
[Notifications](Notifications.md) (connection-added push, 100-Connection milestones), [Dashboard](Dashboard.md) (`connectionStats`).

## 7. Safeguards

`protectedRoute` (session, active member, same-origin on writes); owner/admin check server-side; strict schemas; edits never change owner/id/CreatedAt;
the runner never deletes Connections; import and Network Finder never overwrite a member's row.

## 8. Tests

- `tests/integration/connections.test.ts`, `connection-six-fields-api.test.ts`, `connection-registration-concurrency.test.ts`, `connection-registration-stress.test.ts`, `pasted-connections.test.ts`, `connection-drafts.test.ts`, `connection-chat-notifications.test.ts`
- `tests/unit/connection-form.test.tsx`, `connection-six-fields.test.ts`, `connection-role.test.ts`, `connection-added-by-jobsync.test.tsx`, `connection-notification-link.test.tsx`, `connections-row-memo.test.tsx`
- e2e: `tests/e2e-isolated/connections.spec.ts`

```bash
npx vitest run tests/integration/connections.test.ts tests/integration/pasted-connections.test.ts tests/unit/connection-form.test.tsx
```
