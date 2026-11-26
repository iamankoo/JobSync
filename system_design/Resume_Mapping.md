# Resume Mapping (which PDF is attached to a draft)

## 1. What it does

For a manual or imported Connection with a known role, each member's draft carries **that member's own** résumé PDF, chosen by role:
the role picks a résumé **kind** (`AIML`, `SDE`, `WebD`, `DevOps`, `Data`), and the kind picks an exact file name from the member's uploads
(Profile → My Resumes). Missing specialised kind → the same member's SDE résumé (reason recorded). No usable SDE résumé → no attachment and a
review flag. Another member's résumé is never a candidate.

## 2. Source files and functions

| File | Functions / role |
|---|---|
| `src/config/resume-map.ts` | `MEMBER_RESUME_FILES` (exact names per member/kind), `RESUME_KINDS`, `resumeKindForRole`, `planResume` |
| `src/lib/network-finder/gateways.ts` | `existingResumes` (lists the member's uploads via `listResumes`, exact-name match, loads bytes, checks `%PDF-` and `MAX_ATTACHMENT_BYTES`, 10-min cache `RESUME_CACHE_TTL_MS`) |
| `src/lib/gmail/attachment.ts` | `DraftAttachment`, `ResumeResult`, `ResumeLookup`, `MAX_ATTACHMENT_BYTES`, `safeAttachmentName` |
| `src/lib/network-finder/pipeline.ts` | `draftForContact`: calls `deps.resumes(memberId, job.title)`; flags `unmapped`/`missing`/`unreadable` in the review note |
| `src/lib/google-sheets/member-files-service.ts` | `listResumes`, `loadResume`, `addResume`, `deleteResume`, `renameResume` (MemberFiles + ChatFiles tabs) |
| `src/app/api/profile/resumes/*`, `src/components/profile/resumes-card.tsx` | upload/list/rename/delete in Profile |
| `src/lib/gmail/drafts.ts` | `buildRawMessage` (multipart with the PDF) |

## 3–4. Interaction and data flow

Only during drafting. Role (Role to Apply / notes) → `resumeKindForRole` → `planResume(member, role, uploads)` → `existingResumes` reads bytes
from the ChatFiles chunks → attached to the Gmail draft. Uploads are metadata rows in `MemberFiles` (`RecordID, MemberID, Kind, FileID, FileName, MimeType, SizeBytes, UploadedAt`) with bytes in `ChatFiles`.

## 5. Where to change it

Add/rename a résumé: upload it in Profile, then put its **exact** name in `MEMBER_RESUME_FILES`. Role → kind rules: `resumeKindForRole`.
Fallback policy: `planResume`. Validation/caching of the file: `existingResumes`.

## 6. Affected features

[Drafts](Drafts.md), [Email Composition](Email_Composition.md), [Profile](Profile.md) (renaming a file breaks the exact-name mapping).

## 7. Safeguards

Every lookup is scoped to the member id; exact unique name; PDF magic bytes and size checked; never guesses; the bytes are never modified.

## 8. Tests

`tests/integration/short-email-resume-attachment.test.ts`, `tests/integration/resume-rename.test.ts`, `tests/integration/profile-uploads.test.ts`, `tests/unit/resumes-rename.test.tsx`

```bash
npx vitest run tests/integration/short-email-resume-attachment.test.ts tests/integration/resume-rename.test.ts
```
