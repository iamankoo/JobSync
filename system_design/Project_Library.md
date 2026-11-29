# Project Library and Project Keywords

## 1. What it does

Two linked features that decide the **project section** of each draft (nothing else in an email changes):

- **My Projects** (Profile): each member keeps up to **30** projects of their own: name (required), short description, tech stack, detailed
  context, primary category (`AI/ML` or `SDE`) and free-text keywords. Add with the plus button, edit, delete.
- **Project Keywords** (Connection): an optional free-text field on the Add/Edit Connection form (e.g. `Voice AI, RAG, Backend Engineering`),
  stored in **Connections column Q** (`ProjectKeyword`).
- A pure, deterministic **matcher** picks, from the member's OWN projects, one primary and (if one is suitable) one supporting project for a
  connection's keywords. `draftForContact` (`network-finder/pipeline.ts`) uses it through `composeFixedEmail`
  (`network-finder/fixed-template.ts`): see section 4.
- The six approved fixed templates (`src/config/fixed-email-templates.ts`) are the email. A keyword that matches replaces ONLY their project
  section; no keyword, no match, an empty library or a matched project with no saved details = the fixed template exactly as approved.
  Resume choice, Gmail draft creation and sending (still disabled) are unchanged.

## 2. Source files and functions

| File | Role |
|---|---|
| `src/lib/projects/types.ts` | `Project`, `PROJECT_CATEGORIES`, `MAX_PROJECTS` (30) and the field limits (client-safe) |
| `src/lib/projects/keywords.ts` | `splitKeywords`, `normalizeKeyword` |
| `src/lib/projects/matching.ts` | `matchProjects(connectionKeyword, projects)` (pure) |
| `src/lib/projects/select.ts` | `selectProjectsFor(memberId, connection)`: reads that member's own library, then matches |
| `src/config/project-keyword-aliases.ts` | `KEYWORD_ALIAS_GROUPS` (synonym and related groups; plain data) |
| `src/lib/validation/projects.ts` | `projectInputSchema` (browser form and server) |
| `src/lib/google-sheets/projects-service.ts` | `listProjects`, `addProject`, `updateProject`, `deleteProject` (session member only) |
| `src/app/api/profile/projects/route.ts`, `.../[projectId]/route.ts` | `GET`/`POST`, `PUT`/`DELETE`; every call needs `requireProfileUnlock` |
| `src/components/profile/projects-card.tsx` | the My Projects card (`ProfileForm`) |
| `src/lib/profile/unlocked.ts` | the unlock response now also carries `projects` (null if the tab is missing or unreadable) |
| `src/lib/validation/connections.ts`, `google-sheets/rows.ts`, `schema.ts`, `connections-service.ts`, `components/connections/connection-form.tsx` | `projectKeyword` on Connections |
| `src/lib/outreach/contacts.ts`, `importer.ts`, `types.ts` | an optional `ProjectKeyword` column of the Outreach Database is copied to the new Connection |

## 3. Data

- **MemberProjects** tab (optional): `ProjectID, MemberID, Name, Description, TechStack, Context, Category, Keywords, CreatedAt, UpdatedAt`.
  One row per project; keywords are comma-separated in one cell. Without the tab the card says "not set up" and the APIs answer 503
  `projects_unavailable`; nothing else is affected.
- **Connections** column **Q** `ProjectKeyword` (optional trailing header). A sheet without the header keeps working (the value is still
  stored in Q). Older rows (12 or 16 cells) parse without a keyword.

## 4. Matching (see the header of `matching.ts`)

Keyword level, strongest first: **exact** 100 (same after normalisation: case, hyphens, punctuation), **synonym** 85 (same alias group),
**partial** 70 (whole-word containment), **related** 55 (related alias groups). Tech stack, name, description and context only add a small
capped bonus and never qualify a project alone. Primary = best total (needs a keyword match of at least *related*); supporting = another project
matched by a connection keyword or sharing a keyword with the primary; otherwise only the primary is returned. Ties: older project, then id.
Result `status`: `matched`, `primary-only`, `no-match`, `no-keyword`, `no-projects`.

## 4a. How drafting uses it

1. The role decides the template: an AI/ML role (the same test that picks the AI/ML resume, `resumeKindForRole`) -> the member's AI/ML
   template, every other role -> the SDE template. Aniket: AI/ML = DeepLens + LocoPilot, SDE = EdgeFlow + JobSync. Lakshya: AI/ML = DarwixAI +
   KodEx, SDE = Load GO + QueueSaathi. Rishi: AI/ML = CodeScout + HookForge, SDE = UnityFund + HookForge.
2. No Project Keywords, a keyword nothing matches, or no saved projects = those fixed projects. The library is only read when a keyword exists
   (`deps.projects`, `existingProjects` in `gateways.ts`); a failed read keeps the fixed template.
3. A match: the best primary project from THAT member's own library replaces the template's FIRST approved project. It is shown as
   `<saved name>: <saved Description>` with the Description EXACTLY as saved: never rewritten, shortened or extended, and the TechStack and
   the detailed Context are never added.
   - Only one library project matches: the template's own SUPPORTING project (its second approved project) stays next to it, e.g. Aniket
     AI/ML = WOW Ai + LocoPilot, Aniket SDE = WOW Ai + JobSync. Nothing else is substituted.
   - Two library projects match (primary + the matcher's supporting one): both are used, as before.
   - A matched primary with no saved Description, or saved text that fails the draft checks: the fixed template is kept unchanged.
4. Everything else (greeting, introduction, links, resume line, sign-off) is the approved text with only the recipient, company, role and one
   company-specific phrase filled in. The choice is recorded in the draft's ledger note (`projects: ...`).
5. A neutral enquiry (the role could not be read) is not a template email and is unchanged.

## 4b. Anni's purpose matcher, role rule and achievement sentence

- **Limits:** a project's Description may be up to **500** characters (`PROJECT_DESCRIPTION_MAX`); TechStack 300, Context 3000, 15 keywords.
  Write the Description as a short product explanation (what it does, the engineering, verified results); use TechStack for technologies,
  Keywords for searchable concepts and Context for the detailed evidence.
- **Who:** `PROJECT_MATCHING_V2_MEMBERS = ["anni"]` (`src/config/project-matching-v2.ts`). Lakshya and Rishi keep the original keyword matcher unchanged.
- **How (`src/lib/projects/matching-v2.ts`):**
  1. A role is AI/ML or SDE; only saved projects of that Category are eligible (an AI/ML project never enters an SDE role and the reverse).
  2. Each keyword is mapped to purpose domains (voice, agentic, retrieval, document intelligence, computer vision, automation, systems, real time,
     full stack; broad: LLM, ML; context: healthcare, compliance). The same keyword scores 100, a synonym 85, a related concept 70. Broad and context
     domains count less and never qualify a project. Technology words (backend, Python, FastAPI, PostgreSQL, Docker, API, React, ...) count nothing.
  3. The approved fixed projects compete too (profiles in the config). The best two are chosen by how much meaning each adds; the approved projects
     start 20 points ahead, so a library project must clearly win. One winner replaces ONE approved project (the other stays); two winners replace
     both; no winner = the approved template exactly.
  4. A saved copy of an approved project (same name), a duplicate name, or a project without a Description is ignored; saved text that fails the draft
     checks falls back to the approved template.
- **Per-member keyword tags (`src/lib/projects/member-keywords.ts`):** the Project Keywords field is shared by all three members, so a keyword written
  for one member's projects could steer another's. Write `Voice AI, RAG [anni] Voice AI [lukky] Agentic AI` : untagged text is shared, a tagged part
  applies only to that member and replaces the shared text for them. Existing untagged keywords behave exactly as before.
- **Roles (Anni, `resumeKindForAnni` in `config/resume-map.ts`):** backend, full stack, software engineer/developer, SDE, platform, systems and
  application engineer roles are SDE (SDE template, SDE resume, SDE projects) unless the AI wording comes first ("AI Engineer", "AI Software
  Engineer"). DevOps/SRE/cloud, Data and pure front-end roles keep their resumes. Lakshya and Rishi keep the original rule.
- **Achievement sentence:** both Aniket templates carry "I ranked 88th in Bajaj HackRx 2025 among approximately 10,000 teams and cleared the initial
  rounds of the Smart India Hackathon twice." directly after the DSA sentence.

## 5. Where to change it

| Change | Edit |
|---|---|
| Limits (30 projects, field sizes) | `src/lib/projects/types.ts` (server and form both use them) |
| What counts as the same / related keyword | `src/config/project-keyword-aliases.ts` (a test checks no term is in two groups) |
| Match strengths and thresholds | `LINK_SCORE`, `PRIMARY_MIN_SCORE`, `SUPPORTING_MIN_SCORE` in `matching.ts` |
| How a matched project is written | `renderProject` / `chooseProjects` in `network-finder/fixed-template.ts` (saved Description verbatim; the template's second project stays when only one matches) |
| The approved template wording | `src/config/fixed-email-templates.ts` (bump `version`) |

## 6. Affected features

[Profile](Profile.md) (unlock response and card), [Connections](Connections.md) (form and column Q), [Outreach Import](Outreach_Import.md)
(optional master column), [Google Sheets Database](Google_Sheets_Database.md) (new optional tab; `status-service.ts` lists it).

## 7. Safeguards

Projects are only what the member typed; the matcher only selects. Every project call is scoped to the session member and another member's id
answers 404. The 30 limit and all validation are enforced on the server. Editing other Connection fields never erases the keyword (the update
only changes keys present in the request). Sending stays disabled (`SENDING_ENABLED = false`); the pre-send draft check still runs (see Email_Composition.md).

## 8. Tests

`tests/unit/project-matching.test.ts`, `tests/unit/connection-project-keyword.test.ts`, `tests/integration/member-projects.test.ts`,
`tests/integration/connection-project-keyword.test.ts`, `tests/integration/project-library-drafting.test.ts`, `tests/unit/fixed-email-templates.test.ts`,
`tests/unit/fixed-template-draft-check.test.ts`

```bash
npx vitest run tests/unit/project-matching.test.ts tests/integration/member-projects.test.ts tests/integration/connection-project-keyword.test.ts
```

## 9. One-time production setup (manual, when the feature is released)

1. Add a tab named `MemberProjects` with the ten headers above in row 1 (the service account already has Editor access).
2. Add `ProjectKeyword` in cell `Connections!Q1` (optional but recommended; values work without it).
3. Optional: add a `ProjectKeyword` column to the Outreach Database `Master Contacts` tab to import keywords.
