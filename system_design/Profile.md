# Profile (`/profile`)

## 1. What it does

Each member's private page, behind a second password (**Profile Lock**, scrypt hash, unlock cookie valid `UNLOCK_TTL_SECONDS` = 15 min):
personal details, professional photo (avatar), a private photo library, résumé uploads (up to `MAX_RESUMES` = 10 PDFs, used by
[Resume Mapping](Resume_Mapping.md)), the Gmail card (connect/disconnect) and sign out. The administrator (Anni, `ADMIN`) can clear another member's Profile password
(`POST /api/profile/admin/reset`, own Profile unlocked); a recovery answer (`PROFILE_RECOVERY_ANSWER_HASH`, Anni only, 5 wrong answers = locked 1 h) is another way to unlock.

## 2. Source files and functions

| File | Functions / role |
|---|---|
| `src/app/(app)/profile/page.tsx` | `ProfilePage` (`hasPassword`) |
| `src/components/profile/profile-gate.tsx`, `profile-form.tsx`, `photo-card.tsx`, `photos-card.tsx`, `resumes-card.tsx`, `gmail-card.tsx`, `admin-reset.tsx`, `logout-section.tsx`, `upload.ts` | UI |
| `src/app/api/profile/route.ts` (`GET`/`PUT`), `unlock/` (`POST`), `password/` (`POST`), `recover/` (`POST`), `admin/reset/` (`POST`), `photo/` (`POST`), `photos/` (`GET`/`POST`), `photos/[recordId]/`, `resumes/` (`GET`/`POST`), `resumes/[recordId]/` | APIs |
| `src/app/api/members/[memberId]/photo/route.ts` | `GET` avatar photo |
| `src/lib/profile/lock-service.ts` | `hasPassword`, `setPassword`, `unlockWithPassword`, `resetPassword`, `unlockWithRecovery`, `requireProfileUnlock`, `unlockCookie`, `ADMIN` |
| `src/lib/profile/unlocked.ts`, `uploads.ts`, `rename.ts` | `unlockedProfile`, `validateProfileUpload`, `normalizePdfName` |
| `src/lib/api/profile-upload.ts` | `readProfileUpload`, `disposition` |
| `src/lib/google-sheets/profile-service.ts` | `readProfile`, `saveProfile` (Members tab columns E–L) |
| `src/lib/google-sheets/member-files-service.ts` | resumes/photos (`listResumes`, `addResume`, `renameResume`, `setPhoto`, `photoVersions`, …) |
| `src/lib/validation/profile.ts` | `profileSchema` |

## 3–4. Interaction and data flow

Members tab (`MemberID, Name, Photo, Active` + optional profile columns, K = password hash, L = failed recovery attempts), `MemberFiles` metadata, `MemberProjects` (My Projects, see [Project Library](Project_Library.md)),
`ChatFiles` bytes. Avatars everywhere come from `photoVersions` (`MemberPhotosProvider` in `src/app/(app)/layout.tsx`).

## 5. Where to change it

Lock rules: `lock-service.ts`; fields: `profileSchema` + `profile-service.ts` + `profile-form.tsx`; upload limits: `lib/profile/uploads.ts`.

## 6. Affected features

[Resume Mapping](Resume_Mapping.md) (file names must match `MEMBER_RESUME_FILES`), [Gmail Integration](Gmail_Integration.md), avatars app-wide, [Notifications](Notifications.md).

## 7. Safeguards

Hashed passwords only; unlock required for every profile API (`requireProfileUnlock`); per-member scoping of files; size/type validation.

## 8. Tests

`tests/integration/profile-lock.test.ts`, `profile-uploads.test.ts`, `profile-photos.test.ts`, `resume-rename.test.ts`, `profile-dashboard-analytics.test.ts`;
`tests/unit/resumes-rename.test.tsx`; e2e `tests/e2e-isolated/profile.spec.ts`

```bash
npx vitest run tests/integration/profile-lock.test.ts tests/integration/profile-uploads.test.ts
```
