# Group Chat (`/group-chat`)

## 1. What it does

A private chat for the three members: text messages, file attachments (≤ `MAX_FILE_BYTES` 2 MB), voice notes, and WebRTC audio/video calls.
The page polls for new messages; the sidebar shows an unread badge. Each new message/call pushes a notification to the others.

## 2. Source files and functions

| File | Functions / role |
|---|---|
| `src/app/(app)/group-chat/page.tsx` | `GroupChatPage` |
| `src/components/chat/chat-view.tsx`, `message-list.tsx`, `composer.tsx`, `call-panel.tsx` | UI |
| `src/components/layout/chat-unread-badge.tsx`, `src/lib/chat/use-unread.ts` | unread badge (`useChatUnread`, `setUnread`) |
| `src/lib/chat/use-chat.ts`, `use-call.ts` | client hooks (`useChat`, `useCall`, `describeMediaError`) |
| `src/lib/chat/files.ts`, `upload-throttle.ts`, `types.ts` | `validateUpload`, `detectFile`, `sanitizeFileName`, `ACCEPTED_EXTENSIONS`, `allowUpload` |
| `src/app/api/chat/messages/route.ts` (`POST`), `poll/route.ts` (`GET`), `read/route.ts` (`POST`), `unread/route.ts` (`GET`), `upload/route.ts` (`POST`), `call/route.ts` (`POST`), `files/[fileId]/route.ts` (`GET`) | APIs (all `protectedRoute`) |
| `src/lib/api/chat.ts` | `whenChatReady`, `sendMessageSchema`, `readSchema`, `pollSchema` |
| `src/lib/google-sheets/chat-service.ts` | `listMessages`, `sendTextMessage`, `sendAttachmentMessage`, `sendCallMessage`, `markRead`, `countUnread`, `CHAT_CACHE_MS` |
| `src/lib/google-sheets/chat-files-service.ts` | `storeChatFile`, `loadChatFile`, `deleteStoredFile`, `chunkCountFor` (base64 chunks) |
| `src/lib/google-sheets/call-service.ts` | `getCallState`, `applyCallAction`, `deriveActiveCall`, `CALL_MAX_MS`, `PRESENCE_MS` |
| `src/lib/push/notify.ts` | `notifyChatMessage`, `notifyCallStarted` |

## 3–4. Interaction and data flow

Tabs: `ChatMessages` (`MessageID, MemberID, Kind, Text, FileID, FileName, MimeType, SizeBytes, DurationSec, CreatedAt`), `ChatFiles`
(`FileID, Seq, Data` base64 chunks, also used for profile uploads), `ChatReads` (`MemberID, LastReadRow, UpdatedAt`), `CallSignals`
(short-lived WebRTC signalling). Optional tabs: without them the page says chat is not set up.

## 5. Where to change it

Limits/types: `lib/chat/files.ts`; message storage: `chat-service.ts`; calls: `call-service.ts`, `use-call.ts`, `call-panel.tsx`; UI: `components/chat/*`.

## 6. Affected features

[Notifications](Notifications.md); `ChatFiles` storage is shared with [Profile](Profile.md) uploads and [Resume Mapping](Resume_Mapping.md).

## 7. Safeguards

Files only downloadable through the authorised route; upload throttle; type/size validation; signalling pruned automatically.

## 8. Tests

`tests/integration/chat.test.ts`, `call-signalling.test.ts`, `connection-chat-notifications.test.ts`; e2e `tests/e2e-isolated/chat.spec.ts`

```bash
npx vitest run tests/integration/chat.test.ts tests/integration/call-signalling.test.ts
```
