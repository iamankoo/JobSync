# Notifications (Web Push)

## 1. What it does

Browser Web Push to members' devices (VAPID; up to `MAX_DEVICES_PER_MEMBER` = 8 devices each):
- **Event pushes to the other members**: job added, job applied, Connection added, chat message, call started (`notifyOthers`).
- **System notifications to everyone** from the outreach cycle: "N new Connections" milestones every `MILESTONE_SIZE` (100) Connections
  (`announceConnectionMilestones`, counted from the recorded counting start; each milestone claimed once in the Outreach State tab).
- **Private alerts** to one member: Gmail authorisation expiring/lapsed (`notifyMember` via `runGmailHealth`).
- **Daily 10 AM / 10 PM slots** (`/api/cron/daily-notifications`): implemented but **inactive** (no scheduler calls it; do not activate without the owner).

## 2. Source files and functions

| File | Functions / role |
|---|---|
| `src/lib/push/notify.ts` | `notifyOthers`, `notifyEveryone`, `notifyMember`, `notifyJobAdded`, `notifyJobApplied`, `notifyConnectionAdded`, `notifyChatMessage`, `notifyCallStarted` (sent after the response; never fail the action) |
| `src/lib/push/payload.ts` | payload builders (`jobAddedPayload`, `connectionAddedPayload`, `connectionsAddedPayload`, `chatMessagePayload`, …), `safeUrl` |
| `src/lib/push/config.ts` | `loadVapidConfig` (`VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT`) |
| `src/lib/push/browser.ts` | `ensureSubscribed`, `pushAvailable`, `removeThisDevice` (client) |
| `src/lib/push/validation.ts` | `subscribeSchema`, `unsubscribeSchema`, `isAllowedPushEndpoint` |
| `src/lib/push/daily.ts`, `daily-run.ts`, `quotes.ts` | `SLOT_WINDOWS`, `morningPayload`, `nightPayload`, `runDailyNotifications` |
| `src/lib/outreach/announce.ts` | `ensureCountingStart`, `announceConnectionMilestones`, `dueMilestones`, `countedConnectionIds` |
| `src/lib/google-sheets/push-service.ts` | `saveSubscription`, `removeSubscription`, `listSubscriptionsFor`, `removeSubscriptionsById` (PushSubscriptions tab) |
| `src/lib/google-sheets/notification-log-service.ts` | `claimSlot`, `finishSlot`, `pruneLog` (NotificationLog tab; daily slots at most once per member per local date) |
| `src/app/api/push/config/route.ts` (`GET`), `push/subscriptions/route.ts` (`POST`/`DELETE`), `push/status/route.ts` (`POST`) | APIs |
| `src/app/api/cron/daily-notifications/route.ts` | `GET ?slot=morning|night` (Bearer `CRON_SECRET`; refused outside the local window) |
| `public/sw.js` | service worker (`push`, `notificationclick`, `pushsubscriptionchange`) |
| `src/components/notifications/notification-gate.tsx` | `NotificationGate` (permission prompt, mounted in `app-shell.tsx`) |

## 3–4. Interaction and data flow

Action saved → `notify*` → read the recipients' subscriptions → `web-push` send → stale subscriptions removed. Milestones: the cycle counts
Connections created since the counting start (`OUTREACH_COUNT_MANUAL_IDS` seeds), claims `milestone:connections:<n>` in Outreach State, delivers, completes.

## 5. Where to change it

Texts/links: `payload.ts`; who receives: `notify.ts`; milestone size/rules: `announce.ts`; daily slots: `daily.ts`, `daily-run.ts`.

## 6. Affected features

Jobs, applications, Connections, chat, the outreach cycle, Gmail health.

## 7. Safeguards

Push never blocks or fails the action; de-duplication by event key; exactly-once milestone claims; daily slots refused outside their window.

## 8. Tests

`tests/integration/push-notifications.test.ts`, `outreach-notifications.test.ts`, `daily-notifications.test.ts`, `connection-chat-notifications.test.ts`;
`tests/unit/push-payload-sw.test.ts`, `tests/unit/notification-gate.test.tsx`; e2e `tests/e2e-isolated/notifications.spec.ts`

```bash
npx vitest run tests/integration/push-notifications.test.ts tests/integration/outreach-notifications.test.ts
```
