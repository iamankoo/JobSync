# Email Composition (subject and body of every draft)

## 1. What it does

Writes the draft each member gets for a Connection, **as that member**, using only verified facts: the member's own profile
(`src/config/member-email-profiles.ts`), the Connection (name, designation, company, Role to Apply / notes), and what the company's **own**
website and careers board say. An optional LLM writer (NVIDIA Nemotron, `NEMOTRON_*` env) writes within a fixed plan; if it is unavailable or
its text fails validation, a deterministic template fill is used. Bodies are 100–150 words (`MIN_WORDS`/`MAX_WORDS`), hard line breaks inside a
paragraph are reflowed, and the member's signature is appended when configured.

### Approved fixed templates (Project Library release)

When the role is known, the body is NOT written by the LLM: it is the member's approved fixed template for the role family (AI/ML or SDE), six
in all (`src/config/fixed-email-templates.ts`, assembled by `src/lib/network-finder/fixed-template.ts`). Only the greeting name ("Hi <first
name>," or "Hi Hiring Team,"), the company, the role, one verified company-specific phrase and - for a Connection with matching Project
Keywords - the project section change (see [Project Library](Project_Library.md)). The subject is "Application for <role> at <company>". A
neutral enquiry (role unknown) keeps the older claim-free wording described below. The legacy composer, the Nemotron writer and the ten role
templates remain in the code for the neutral enquiry and the plan, but no longer write role-based bodies.

The pre-send check (`src/lib/outreach/draft-check.ts`, sending is disabled) accepts these drafts: "Hi <name>," (legacy "Dear <name>," drafts are
still valid), up to `FIXED_TEMPLATE_MAX_WORDS` (350) words, and the role may be named in the subject. Everything else it checks is unchanged.

## 2. Source files and functions

| File | Functions / role |
|---|---|
| `src/lib/network-finder/pipeline.ts` | `draftForContact` (`compose` callback: role reading, research, plan, writer, fallback, resume, review notes), `matchingBoardJob` |
| `src/lib/network-finder/email-composer.ts` | `buildEmailPlan`, `selectTemplate`/`matchTemplate`, `pickHighlights`, `matchSkills`, `subjectFor`, `recipientFirstName`, `composeFallback`, `assembleEmail`, `cleanParagraphs`, `reflowParagraph`, `validateEmail`, `signatureFor`, `jobsForCompany`, `MAX_WORDS`/`MIN_WORDS`/`TARGET_MAX_WORDS` |
| `src/lib/network-finder/connection-role.ts` | `roleForManual`, `roleForConnection`, `extractRole` (role from Role to Apply or the notes; ambiguous/none = neutral enquiry + review flag) |
| `src/lib/network-finder/company-research.ts` | `createCompanyResearcher`, `discoverPages`, `websiteCandidates`, `pageNamesCompany`, `asEmailJob`, `RESEARCH_TTL_MS` |
| `src/lib/network-finder/providers/company-facts.ts`, `http/page-summary.ts` | verified facts from official pages |
| `src/lib/network-finder/providers/brain.ts` | `Brain` interface, `ruleBrain` (no LLM) |
| `src/lib/network-finder/providers/nemotron.ts` | `createNemotronBrain`, `loadNemotronConfig` (used when `NEMOTRON_API_KEY` is set; falls back to rules) |
| `src/lib/network-finder/job-allocation.ts` | `pickJobForMember` (the opening that fits the member's verified skills) |
| `src/config/email-templates.ts` | `EMAIL_TEMPLATES`, `DEFAULT_TEMPLATE`, `TEMPLATES_BY_ID` (structure/emphasis per role family; `version` recorded) |
| `src/config/member-email-profiles.ts` | `MEMBER_EMAIL_PROFILES` (verified facts per member) |
| `src/config/skills.ts` | `SKILLS`, `TEMPLATE_IDS`, `getSkill` |
| `src/config/outreach-wording.ts` | `FALLBACK_SALUTATION` ("Hiring Team"), `FALLBACK_COMPANY`, `isFallbackCompany` |
| `src/lib/network-finder/config.ts` | `loadNetworkFinderConfig` (`profiles`, `signatures`, `draftDelayMs` …) |

## 3. Interaction

Runs inside the drafting worker only ([Drafts](Drafts.md)); no UI or API of its own. Company research makes polite public HTTP requests
(`PoliteFetcher`, robots.txt respected) and stores results for reuse (`ResearchStore` via `createSheetsStores`).

## 4. Data flow

Connection → `roleForManual` (manual and imported Connections) or Jobs-sheet openings (`jobsForCompany`, Network Finder contacts) →
research (only when something is missing) → `buildEmailPlan` → writer (`brain.writeDraft`) → `cleanParagraphs` + `assembleEmail` →
`validateEmail` (invalid → `composeFallback`) → resume attachment ([Resume Mapping](Resume_Mapping.md)) → `{ subject, body, review?, note?, attachment? }`
→ `distributeDrafts` → Gmail. Review notes (e.g. "company research unavailable", "no resume mapped") are stored in the ledger `Detail`.

## 5. Where to change it

| Change | Edit |
|---|---|
| Wording/structure per role | `src/config/email-templates.ts` (bump `version`) |
| A member's facts / signature | `src/config/member-email-profiles.ts`, `network-finder/config.ts` (`signatures`) |
| Length limits, subject, greeting | `email-composer.ts` (`MAX_WORDS`, `MIN_WORDS`, `subjectFor`, `recipientFirstName`) |
| Paragraph wrapping | `cleanParagraphs` / `reflowParagraph` |
| Which role is used | `connection-role.ts` |
| LLM on/off | `NEMOTRON_API_KEY`, `NEMOTRON_MODEL`, `NEMOTRON_BASE_URL`, `NEMOTRON_MAX_RPM`, `NEMOTRON_THINKING` |

## 6. Affected features

All drafts (manual, imported, Network Finder) and the Network Finder job-application drafts; [Resume Mapping](Resume_Mapping.md) uses the same role.

## 7. Safeguards

No invented facts (only member profile + official pages); a neutral enquiry is never given to the LLM; validation rejects drafts that mention
another member, exceed limits or miss required parts; fallback is deterministic.

## 8. Tests

- `tests/unit/email-composer.test.ts`, `tests/unit/email-paragraph-flow.test.ts`, `tests/unit/network-finder-draft-names.test.ts`, `tests/unit/connection-role.test.ts`, `tests/unit/company-research-pages.test.ts`
- `tests/integration/network-finder-personalised-drafts.test.ts`, `manual-connection-role-drafts.test.ts`, `short-email-resume-attachment.test.ts`, `six-field-connection-drafts.test.ts`

```bash
npx vitest run tests/unit/email-composer.test.ts tests/unit/email-paragraph-flow.test.ts tests/integration/manual-connection-role-drafts.test.ts
```
