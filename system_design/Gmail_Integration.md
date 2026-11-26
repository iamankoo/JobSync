# Gmail Integration

## 1. What it does

Each member connects **their own** Gmail (Profile → Gmail card, or the Gmail Drafts page). JobSync then creates drafts in that mailbox
([Drafts](Drafts.md)). It never sends automatically: `SENDING_ENABLED = false` (`src/lib/outreach/types.ts`) and `sendDraftFor` throws
`AutoSendDisabledError`; members send drafts by hand in Gmail. The runner warns a member privately before their Google authorisation expires
(the OAuth app is in Testing mode: refresh tokens last 7 days).

## 2. Source files and functions

| File | Functions / role |
|---|---|
| `src/app/api/gmail/connect/route.ts` | `GET`: session + active check, `loadGmailConfig`, `signState` + nonce cookie (`STATE_COOKIE`, path `/api/gmail`, 10 min), redirect to Google |
| `src/app/api/gmail/callback/route.ts` | `GET`: `verifyState`, `exchangeCode`, `encryptToken`, `upsertGmailAccount`, redirect to `/gmail?connected=1` |
| `src/app/api/gmail/disconnect/route.ts` | `POST`: revoke + clear the member's own token |
| `src/app/api/gmail/status/route.ts` | `GET`: `gmailOverview` (own address; others connected yes/no) |
| `src/app/api/gmail/counters/route.ts` | `GET`: draft/sent counters |
| `src/lib/gmail/oauth.ts` | `buildAuthUrl`, `signState`, `verifyState`, `newNonce`, `exchangeCode`, `refreshAccessToken`, `revokeToken`, `GmailAuthError` |
| `src/lib/gmail/config.ts` | `loadGmailConfig`, `GMAIL_SCOPES` (`openid`, `email`, `gmail.compose`), `GMAIL_METADATA_SCOPE` (only with `GMAIL_TRACK_SENT`), `requestedScopes`, `trackSentEnabled` |
| `src/lib/gmail/crypto.ts` | `encryptToken` / `decryptToken` (AES-256-GCM, `GMAIL_TOKEN_ENCRYPTION_KEY`) |
| `src/lib/gmail/store.ts` | `readGmailAccounts`, `upsertGmailAccount`, `updateGmailStatus` (NF_GmailAccounts), `readDraftLedger`, `recordDraft` (NF_Drafts) |
| `src/lib/gmail/drafts.ts` | `accessFor` (refresh → access token, cached by `access-cache.ts`), `createDraftFor`, `buildRawMessage` (MIME, optional PDF), `isGmailConnected`, `checkDraftState` |
| `src/lib/gmail/send.ts` | `sendDraftFor` (gated, throws while disabled), `readDraftFor`, `reconcileDraftSend`, `inspectDraftFor`, `classifySendResponse` |
| `src/lib/gmail/overview.ts` | `gmailOverview` |
| `src/lib/gmail/draft-backlog.ts` | `getDraftPresence` (cached `drafts.list`, send step only) |
| `src/lib/outreach/gmail-health.ts` | `runGmailHealth`, `classify` (warn between `EXPIRY_WARN_FROM_DAYS` 6 and `EXPIRY_WARN_UNTIL_DAYS` 8 days after connect; lapsed alerts) |
| `src/components/gmail/gmail-connect.tsx`, `src/components/profile/gmail-card.tsx` | UI |

## 3. Interaction

```
Member ─► /api/gmail/connect ─► Google consent ─► /api/gmail/callback ─► NF_GmailAccounts (encrypted refresh token)
Runner ─► createDraftFor(member) ─► accessFor (refresh token → access token) ─► POST gmail/v1/users/me/drafts
Runner ─► runGmailHealth ─► notifyMember (private push) when expiring/lapsed
```

## 4. Data flow

NF_GmailAccounts: `MemberID, GmailAddress, RefreshTokenEnc, Scope, Status, ConnectedAt, UpdatedAt, LastError`. A revoked/expired token sets
status `reauth_required`, drafting records `skipped_unauthorized` and retries after reconnecting. Tokens never leave the server or appear in logs.

## 5. Where to change it

OAuth flow: `oauth.ts` + `connect`/`callback` routes. Scopes: `config.ts`. Token storage: `store.ts`, `crypto.ts`. Draft MIME: `buildRawMessage`.
Expiry warnings: `gmail-health.ts`. Sending (must stay disabled): `SENDING_ENABLED` in `outreach/types.ts`, `send.ts`, `send-workflow.ts`.

## 6. Affected features

[Drafts](Drafts.md), [Profile](Profile.md) (Gmail card), [Notifications](Notifications.md) (health alerts), [Analytics](Analytics.md) (sent stats).

## 7. Safeguards and configuration

Signed state bound to the member + nonce cookie (no cross-member connect); per-member scoping of every Gmail call; encrypted tokens; sending
compile-time disabled. Env: `GOOGLE_OAUTH_CLIENT_ID`, `GOOGLE_OAUTH_CLIENT_SECRET`, `GOOGLE_OAUTH_REDIRECT_URI`, `GMAIL_TOKEN_ENCRYPTION_KEY`,
`GMAIL_TRACK_SENT`. Setup: `docs/network-finder/gmail-oauth.md`.

## 8. Tests

- `tests/unit/gmail.test.ts`, `tests/unit/outreach/gmail-health.test.ts`, `tests/unit/outreach/gmail-send.test.ts`, `tests/unit/outreach/send-surface.test.ts`
- `tests/integration/gmail-drafts.test.ts`, `network-finder-gmail.test.ts`, `no-automatic-send.test.ts`, `sent-tracking.test.ts`, `sent-counter.test.ts`

```bash
npx vitest run tests/unit/gmail.test.ts tests/integration/gmail-drafts.test.ts tests/integration/no-automatic-send.test.ts
```
