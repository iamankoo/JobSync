# Authentication and access control

## 1. What it does

Three fixed members sign in by choosing their name and entering a personal **access code**. A signed JWT session cookie (30 days by default)
identifies the member on every request. Pages under `src/app/(app)` redirect to `/login` without a session; every member API route is wrapped
in `protectedRoute` (session + member must be Active + same-origin for writes). `/` redirects to `/login` (307), and `/login` forwards an already
signed-in member to `/dashboard`. Public pages: `/privacy`, `/terms`.

## 2. Source files and functions

| File | Functions / role |
|---|---|
| `src/app/(auth)/login/page.tsx` | `LoginPage` (redirects to `/dashboard` when `getSession()` is set) |
| `src/components/auth/login-screen.tsx` | the form (`fetch("/api/auth/login")`) |
| `src/app/api/auth/login/route.ts` | `POST`: `isSameOrigin`, `loginSchema`, `checkRateLimit` (key = client IP + member), `verifyAccessCode`, `recordFailure`/`resetFailures`, `createSessionToken`, sets the cookie |
| `src/app/api/auth/logout/route.ts` | `POST`: clears the cookie |
| `src/lib/auth/codes.ts` | `verifyAccessCode` (constant-time; env `ACCESS_CODE_ANNI`, `ACCESS_CODE_LUKKY`, `ACCESS_CODE_RISHII`; dev-only fallback codes; fails closed in production) |
| `src/lib/auth/session.ts` | `createSessionToken`, `verifySessionToken`, `getSession`, `sessionCookieOptions`, `sessionMaxAgeSeconds`, `secretKey` (`SESSION_SECRET`, `SESSION_MAX_AGE_SECONDS`) |
| `src/lib/auth/rate-limit.ts` | `checkRateLimit`, `recordFailure`, `resetFailures` (`LOGIN_MAX_ATTEMPTS` 5 per `LOGIN_WINDOW_MS` 15 min, in memory per instance) |
| `src/lib/auth/request.ts` | `isSameOrigin`, `clientIp`, `jsonError` |
| `src/config/auth.ts` | `SESSION_COOKIE`, `DEFAULT_SESSION_MAX_AGE_SECONDS`, `LOGIN_MAX_ATTEMPTS`, `LOGIN_WINDOW_MS` |
| `src/lib/validation/auth.ts` | `loginSchema` |
| `src/lib/api/protected-route.ts` | `protectedRoute(handler, { mutates })` |
| `src/lib/api/responses.ts` | `ok`, `errorJson`, `errorResponse`, `ApiError`, `readJsonBody` (`MAX_BODY_BYTES` 16 KB) |
| `src/lib/google-sheets/members-service.ts` | `isMemberActive` (Members tab `Active`), `resetMembersCache` |
| `src/lib/pages/load.ts` | `loadForMember` (pages: session → member → data, friendly error states) |
| `src/app/(app)/layout.tsx` | session check / redirect, `recordVisit`, due follow-ups, photo versions |
| `src/config/members.ts` | `MEMBER_IDS`, `MEMBERS`, `ADMIN_MEMBER_ID`, `isAdmin`, `getMember` |
| `src/lib/client/use-logout.ts`, `src/components/profile/logout-section.tsx` | sign out |
| `next.config.ts` | `/` → `/login` redirect, security headers (nosniff, `X-Frame-Options: DENY`, referrer policy) |

## 3–4. Interaction and data flow

Login → cookie (`httpOnly`, `secure` in production, `sameSite=lax`) → server components and route handlers call `getSession()`; identity is
**never** taken from the request body. Cron routes do not use sessions; they check a Bearer secret (see [Cron and Automation](Cron_and_Automation.md)).

## 5. Where to change it

Codes: env vars (Vercel). Session length: `SESSION_MAX_AGE_SECONDS`. Rate limit: `src/config/auth.ts`. Add a member: `src/config/members.ts`
plus a Members-tab row and an access-code env var (and every per-member config such as `MEMBER_RESUME_FILES`, `MEMBER_EMAIL_PROFILES`).
Protection of a new route: wrap it in `protectedRoute` (pass `{ mutates: true }` for POST/PUT/DELETE).

## 6. Affected features

Every page and member API. Profile Lock (a second password for `/profile`) is separate: see [Profile](Profile.md).

## 7. Safeguards

Constant-time comparisons; fail closed without env codes in production; per-IP+member rate limit; same-origin checks; inactive members get 403.

## 8. Tests

`tests/unit/auth.test.ts`, `tests/unit/root-redirect.test.ts`, `tests/integration/auth-routes.test.ts`, `tests/integration/session-persistence.test.ts`,
`tests/integration/admin-permissions.test.ts`, `tests/integration/api-routes.test.ts`, e2e `tests/e2e/auth.spec.ts`

```bash
npx vitest run tests/unit/auth.test.ts tests/integration/auth-routes.test.ts tests/integration/session-persistence.test.ts
```
