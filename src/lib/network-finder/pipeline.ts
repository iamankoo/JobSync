import { getMember, MEMBER_IDS, type MemberId } from "@/config/members";
import { isFallbackCompany } from "@/config/outreach-wording";
import type { Connection, Job } from "@/types/domain";
import { boardUrl, type SeedBoard } from "@/config/job-boards";
import { sweepScans } from "./providers/job-boards";
import { dateInTimezone } from "@/lib/utils/time";
import type { ApolloPool } from "./apollo-pool";
import type { NetworkFinderConfig } from "./config";
import { classifyPersona, rankPeople } from "./contacts";
import { ConnectionIndex, JobIndex, normalizePersonName } from "./dedupe";
import { countsByMember, nextAssignee, type Selection, type SelectionStore } from "./distribution";
import { distributeDrafts, draftKey, type FanoutDeps, type MemberDraftOutcome } from "./draft-fanout";
import { allocate, jobLedgerKeys, pickJobForMember, type EvaluatedJob, type Capacity } from "./job-allocation";
import { asEmailJob, type CompanyResearch, type CompanyResearcher } from "./company-research";
import { evaluateJob, REGIONS, sourceTier, TIER_RANK, type EvalContext } from "./job-eligibility";
import { LAST_WINDOW } from "./job-recency";
import { queueJobAlert, type AlertSender } from "./job-alerts";
import { assembleEmail, buildEmailPlan, composeFallback, jobsForCompany, type EmailJob } from "./email-composer";
import { composeFixedEmail } from "./fixed-template";
import { keywordForMember } from "@/lib/projects/member-keywords";
import type { Project } from "@/lib/projects/types";
import { inferPattern, predictEmail, type PatternEvidence } from "./email-pattern";
import { ApolloPoolExhausted, ProviderError } from "./errors";
import type { ConnectionsGateway, JobsGateway } from "./gateways";
import { toConnectionInput, toJobInput } from "./mapping";
import { roleForManual, type RoleReading } from "./connection-role";
import { isOutreachImportedConnection } from "@/lib/outreach/import-switch";
import type { DraftAttachment, ResumeLookup } from "@/lib/gmail/attachment";
import { ruleBrain, type Brain } from "./providers/brain";
import type { CompanySource, ContactFinder, ContactProvider, JobSource, SearchStats } from "./providers/types";
import { planBatch, qualifyCompany } from "./qualify";
import { backoffDelay, type WorkQueue } from "./queue";
import { recordFor, dueForJobRecheck, type CompanyRegistry } from "./registry";
import { classifyEmployment, ruleVerdict, TARGET_ROLES } from "./roles";
import { activeWindow, BATCH_WINDOWS, type ActiveWindow, type BatchLedger } from "./scheduler";
import { INTERNATIONAL_COUNTRIES, type CompanyCandidate, type EnrichedPerson, type JobCandidate, type QualifiedCompany, type RankedPerson } from "./types";

/**
 * Network Finder orchestration (FREE pipeline; Apollo optional):
 *
 *   discover (public sources) → qualify → [optional enrichment of missing size/country] → plan the day
 *   (30 × 1–25, 10 × ≤100, 10 × ≤250; ~70% US) → queue
 *   → per company: people from the company's public pages / public post (+ Apollo if it works) → brain picks
 *     the useful ones (recruiter → hiring manager → founder → referrer) → de-duplicate → public / predicted email
 *     → save through the Connections service (owner Anni, Not Connected, no message)
 *     → ONE selected contact per company, assigned Anni/Lukky/Rishii (17/17/16 a day)
 *     → for EVERY saved contact, a personalised Gmail DRAFT in each member's own mailbox (never sent)
 *     → openings from public job boards → save through the Jobs service (as Anni)
 *
 * Everything external is injected, so the same code runs against mocks (tests) and the real adapters.
 */
export interface DraftStepDeps {
  members?: FanoutDeps["members"];
  createDraft: FanoutDeps["createDraft"];
  isConnected: FanoutDeps["isConnected"];
  ledger: FanoutDeps["ledger"];
  /** Optional: the whole draft ledger in one read (lets the pending-draft scan avoid one read per key). `detail` lets it tell a valid pending draft from a parked one. */
  snapshot?: () => Promise<ReadonlyMap<string, { status: string; detail?: string }>>;
}

/** One summary push to the team (each member's devices). Never throws. */
export interface BatchNotifier {
  notifyTeam(message: { title: string; body: string; tag: string }): Promise<void>;
}

export interface PipelineDeps {
  config: NetworkFinderConfig;
  sources: readonly CompanySource[];
  /** Free contact sources (company websites, the company's public post). */
  contactFinders?: readonly ContactFinder[];
  /** OPTIONAL Apollo people search/enrichment. A plan restriction or exhausted quota never fails a company. */
  contacts?: ContactProvider;
  pool?: ApolloPool;
  /** OPTIONAL: fills in a candidate's missing size / country from a real source (e.g. Apollo organization enrich). */
  enrichCompany?: (c: CompanyCandidate) => Promise<CompanyCandidate | null>;
  brain?: Brain;
  jobSources: readonly JobSource[];
  /** Delivers the "new job found" notifications to the other two members (see job-alerts.ts). Absent in tests that do not need it. */
  jobAlerts?: { send: AlertSender };
  /** Official ATS boards the daily job search reads (config/job-boards.ts). Independent of company / people discovery. */
  seedBoards?: readonly SeedBoard[];
  /**
   * Finds the member's mapped resume for a role (config/resume-map.ts). Only used for MANUAL connections, and only for members
   * with attachments enabled. Absent = no draft ever carries an attachment.
   */
  resumes?: ResumeLookup;
  /**
   * The member's OWN saved projects (Profile -> My Projects), read only when a Connection has Project Keywords. null = none / unavailable. Absent
   * or failing = the member's fixed template is used as approved (never a failed draft).
   */
  projects?: (memberId: MemberId) => Promise<Project[] | null>;
  /** Reads a company's own website and careers board for the email writer (verified facts and real openings only). */
  research?: CompanyResearcher;
  queue: WorkQueue<CompanyTask>;
  registry: CompanyRegistry;
  ledger: BatchLedger;
  selections?: SelectionStore;
  drafts?: DraftStepDeps;
  notifier?: BatchNotifier;
  connections: ConnectionsGateway;
  /**
   * The sidebar's Outreach Import switch for DRAFTING (outreach/import-switch-store.ts importedConnectionsDraftable): false = Connections imported
   * from the Outreach Database are left out of this drafting pass (only manual ones are drafted); they are not changed, and are drafted again once
   * it is ON. Read once per pass, and only when such a Connection is waiting. Absent = always true (unchanged behaviour). A failed read = false.
   */
  importedDraftable?: () => Promise<boolean>;
  jobs: JobsGateway;
  now?: () => Date;
  /** Per-run state (e.g. Apollo switched off after a plan restriction, so it is not asked again this run). */
  runState?: {
    apolloOff?: string;
    enrichOff?: string;
    relevanceChecksLeft?: number;
    /** Epoch ms by which this run must wrap up (the function time limit); slow steps stop early and resume next run. */
    deadline?: number;
  };
}

/** Milliseconds left in this run (Infinity when the run has no deadline, e.g. tests and local scripts). */
export const timeLeft = (d: PipelineDeps) => (d.runState?.deadline ? d.runState.deadline - Date.now() : Number.POSITIVE_INFINITY);
/** Time a company needs (pages at 1 request/second, Nemotron, Sheets): it is not started with less left. */
const COMPANY_TIME_MS = 30_000;
/** Time one draft round (3 mailboxes) needs. */
const DRAFT_TIME_MS = 12_000;
/** Time one enrichment needs (pages + Nemotron). */
const ENRICH_TIME_MS = 8_000;
/** Time a discovery pass may take (public sources at 1 request/second + enrichment): it only runs after queued work with this much left. */
const DISCOVERY_TIME_MS = 40_000;
/** Least time a single discovery source needs to make progress. */
const SOURCE_MIN_TIME_MS = 15_000;

export interface CompanyTask {
  company: QualifiedCompany;
}

export type Skip = { name: string; reason: string };

export interface CompanyOutcome {
  companyKey: string;
  peopleFound: number;
  contactsSaved: string[];
  contactsSkipped: Skip[];
  jobsSaved: string[];
  jobsSkipped: Skip[];
  /** Provider problems that did not stop the company (e.g. a job source was down, Apollo not in plan). */
  warnings: string[];
  /** Today's selected contact for this company (drafts go to all three members). */
  selected?: { connectionId: string; name: string; assignedTo: MemberId; email?: string; emailStatus: string };
  drafts?: MemberDraftOutcome[];
  /** Contacts whose drafts did not fit in this run (finished by a later run's runPendingDrafts). */
  draftsDeferred?: number;
  /** Connections reached the contact limit: no contacts were added. */
  limitReached?: boolean;
}

const now = (d: PipelineDeps) => (d.now ? d.now() : new Date());
const brainOf = (d: Pick<PipelineDeps, "brain">) => d.brain ?? ruleBrain;
const taskId = (key: string) => `company:${key}`;
/** How many people to look at per company before enriching (enrichment costs credits; search is broader). */
const SEARCH_LIMIT = 10;
/** Optional enrichment calls per discovery run (each is one Apollo credit). */
const ENRICH_PER_RUN = 15;
const describe = (err: unknown, fallback: string) => (err instanceof ProviderError ? `${err.provider}: ${err.kind}` : err instanceof ApolloPoolExhausted ? "apollo: all accounts exhausted" : fallback);

// ---- discovery ------------------------------------------------------------------------------------------

export interface DiscoveryResult {
  enqueued: QualifiedCompany[];
  rejected: number;
  alreadyKnown: number;
  errors: string[];
  /** Why candidates were rejected, counted (e.g. "employee count unknown": 12). */
  rejections?: Record<string, number>;
}

/** Finds up to `wanted` new, qualified companies for the next slots of the day and queues them. Known companies are never re-queued. */
export async function discoverCompanies(deps: PipelineDeps, wanted: number): Promise<DiscoveryResult> {
  const at = now(deps);
  const day = dateInTimezone(at, deps.config.timeZone);
  const result: DiscoveryResult = { enqueued: [], rejected: 0, alreadyKnown: 0, errors: [], rejections: {} };
  const qualified: QualifiedCompany[] = [];
  let enrichBudget = ENRICH_PER_RUN;
  deps.runState ??= {};
  for (const source of deps.sources) {
    // A source is not started with too little time left: it would be killed mid-pass and lose its place.
    if (timeLeft(deps) < SOURCE_MIN_TIME_MS) {
      result.errors.push(`${source.id}: skipped (not enough time left in this run)`);
      continue;
    }
    try {
      const page = await source.discover({ maxEmployees: 250, countries: ["US", ...INTERNATIONAL_COUNTRIES], limit: Math.max(wanted * 3, 10), cursor: await deps.registry.getCursor(source.id), ...(deps.runState?.deadline ? { deadline: deps.runState.deadline } : {}) });
      await deps.registry.setCursor(source.id, page.nextCursor);
      for (const raw of page.companies) {
        let c = raw;
        let q = qualifyCompany(c);
        // Size or country not stated: ask the optional enrichment (a real source), never guess.
        if (!q.qualified && /unknown/.test(q.reason) && c.website && deps.enrichCompany && !deps.runState.enrichOff && enrichBudget > 0 && timeLeft(deps) > COMPANY_TIME_MS + ENRICH_TIME_MS) {
          enrichBudget -= 1;
          try {
            const e = await deps.enrichCompany(c);
            if (e) {
              c = { ...c, ...(c.employeeCount === undefined && e.employeeCount !== undefined ? { employeeCount: e.employeeCount } : {}), ...(!c.countryCode && e.countryCode ? { countryCode: e.countryCode } : {}), ...(e.apolloOrgId ? { apolloOrgId: e.apolloOrgId } : {}), ...(!c.description && e.description ? { description: e.description } : {}), ...(e.factsSource ? { factsSource: e.factsSource } : {}) };
              q = qualifyCompany(c);
            }
          } catch (err) {
            deps.runState.enrichOff = describe(err, "enrichment failed");
            result.errors.push(`enrichment off for this run (${deps.runState.enrichOff})`);
          }
        }
        if (!q.qualified) {
          result.rejected += 1;
          const reason = q.reason.replace(/\(\d+ employees\)/, "").replace(/country \w+ is/, "country is").trim();
          result.rejections![reason] = (result.rejections![reason] ?? 0) + 1;
          continue;
        }
        if (await deps.registry.get(q.company.key)) {
          result.alreadyKnown += 1;
          continue;
        }
        qualified.push(q.company);
      }
    } catch (err) {
      // A source being down or not connected is reported, never papered over with made-up companies.
      result.errors.push(err instanceof ProviderError ? `${err.provider}: ${err.kind}` : `${source.id}: unexpected error`);
    }
  }
  if (qualified.length === 0) return result;
  // The brain scores (only the given companies); the hard rules (tier plan, 70/30) then fill the day's slots.
  const scored = await brainOf(deps).prioritizeCompanies(qualified, qualified.length);
  const startIndex = await deps.ledger.get(`${day}#enqueued`);
  for (const company of planBatch(scored, startIndex, wanted)) {
    if (await deps.queue.enqueue(taskId(company.key), { company }, at.getTime())) {
      await deps.registry.put(recordFor(company, at.toISOString()));
      await deps.ledger.add(`${day}#enqueued`, 1);
      result.enqueued.push(company);
    }
  }
  return result;
}

// ---- one company ----------------------------------------------------------------------------------------

type Candidate = EnrichedPerson & { needsEnrich?: boolean };

/** People from the free finders, plus Apollo if it is available. Returns the pattern evidence too. */
async function gatherPeople(deps: PipelineDeps, company: QualifiedCompany, out: CompanyOutcome): Promise<{ people: Candidate[]; pattern: PatternEvidence | null }> {
  const people: Candidate[] = [];
  const named: { name: string; email: string }[] = [];
  const hosts = new Set<string>(company.domain ? [company.domain] : []);
  for (const finder of deps.contactFinders ?? []) {
    try {
      const found = await finder.findPeople(company);
      for (const h of found.hosts ?? []) hosts.add(h);
      for (const p of found.people) {
        people.push(p);
        if (p.email && p.emailStatus === "public") named.push({ name: p.name, email: p.email });
      }
    } catch (err) {
      // A site asking us to slow down: the company is retried later (nothing is forced).
      if (err instanceof ProviderError && err.kind === "rate_limited") throw err;
      out.warnings.push(describe(err, `${finder.id}: unexpected error`));
    }
  }
  if (deps.contacts && deps.pool && !deps.runState?.apolloOff) {
    try {
      const found = await deps.pool.call(1, (ctx) => deps.contacts!.searchPeople(company, { limit: SEARCH_LIMIT }, ctx));
      for (const p of found) people.push({ ...p, emailStatus: p.email ? "unverified" : "unavailable", needsEnrich: true });
    } catch (err) {
      apolloOff(deps, err, out);
    }
  }
  // The pattern of whichever of the company's own domains has published, named examples.
  let pattern: PatternEvidence | null = null;
  for (const h of hosts) pattern ??= inferPattern(named, h);
  return { people, pattern };
}

/** Apollo is optional: a plan restriction / exhausted quota switches it off for this run and the free pipeline continues. */
function apolloOff(deps: PipelineDeps, err: unknown, out: CompanyOutcome): void {
  if (err instanceof ApolloPoolExhausted || (err instanceof ProviderError && err.provider === "apollo")) {
    deps.runState ??= {};
    deps.runState.apolloOff = describe(err, "apollo");
    out.warnings.push(`${deps.runState.apolloOff} — continuing with free sources`);
    return;
  }
  throw err;
}

const isNetworkFinderEntry = (c: Connection | undefined) => Boolean(c && (c.notes ?? "").startsWith("Source: Network Finder"));

/**
 * Saves up to `peoplePerCompany` new people and any new relevant openings for one company, selects the day's
 * contact for it and creates the drafts. Safe to run again for the same company (e.g. after a crash): people,
 * jobs, the selection and every draft are de-duplicated.
 */
export async function processCompany(deps: PipelineDeps, company: QualifiedCompany): Promise<CompanyOutcome> {
  const at = now(deps);
  const day = dateInTimezone(at, deps.config.timeZone);
  const out: CompanyOutcome = { companyKey: company.key, peopleFound: 0, contactsSaved: [], contactsSkipped: [], jobsSaved: [], jobsSkipped: [], warnings: [] };

  // The company's openings go first: the drafts written for its contacts are about those real roles.
  await saveCompanyJobs(deps, company, out, day);

  const existing = await deps.connections.list();
  const byId = new Map(existing.map((c) => [c.connectionId, c]));
  if (existing.length >= deps.config.contactLimit) {
    out.limitReached = true;
  } else {
    await saveCompanyContacts(deps, company, out, existing, byId, day, at);
  }

  const rec = (await deps.registry.get(company.key)) ?? recordFor(company, at.toISOString());
  await deps.registry.put({
    ...rec,
    status: rec.contactsSaved + out.contactsSaved.length > 0 || out.selected ? "processed" : "no_contacts",
    lastProcessedAt: at.toISOString(),
    lastJobCheckAt: at.toISOString(),
    contactsSaved: rec.contactsSaved + out.contactsSaved.length,
    jobsSaved: rec.jobsSaved + out.jobsSaved.length,
  });
  return out;
}

async function saveCompanyContacts(deps: PipelineDeps, company: QualifiedCompany, out: CompanyOutcome, existing: Connection[], byId: Map<string, Connection>, day: string, at: Date) {
  const index = ConnectionIndex.from(existing);
  const { people, pattern } = await gatherPeople(deps, company, out);
  out.peopleFound = people.length;

  // One entry per person across sources (a website person and the same Apollo person merge; details kept).
  const merged: Candidate[] = [];
  for (const p of people) {
    const twin = merged.find((m) => normalizePersonName(m.name) === normalizePersonName(p.name));
    if (twin) Object.assign(twin, { ...p, ...twin, email: twin.email ?? p.email, linkedinUrl: twin.linkedinUrl ?? p.linkedinUrl, providerId: twin.providerId ?? p.providerId, needsEnrich: Boolean(twin.needsEnrich && p.needsEnrich) });
    else merged.push({ ...p });
  }
  for (const p of merged) if (!classifyPersona(p.title)) out.contactsSkipped.push({ name: p.name, reason: "role not relevant" });
  const relevant = merged.filter((p) => classifyPersona(p.title));
  // The brain decides who is worth contacting; the priority ORDER stays a hard rule inside every brain.
  const chosen = (await brainOf(deps).choosePeople(company, relevant, relevant.length)) as Candidate[];

  // People already in Connections count toward the target, so a retry tops up instead of adding a fresh set.
  let have = 0;
  const eligibleForSelection: { connectionId: string; person: RankedPerson }[] = [];
  const toSave: RankedPerson[] = [];
  for (const person of chosen) {
    if (have + toSave.length >= deps.config.peoplePerCompany) break;
    const knownId = index.idOf(person);
    if (index.duplicateOf(person)) {
      have += 1;
      out.contactsSkipped.push({ name: person.name, reason: `already in Connections (${index.duplicateOf(person)})` });
      const c = knownId ? byId.get(knownId) : undefined;
      // A contact this pipeline saved earlier (interrupted run) can still be today's selection.
      if (c && isNetworkFinderEntry(c) && c.status === "Not Connected") eligibleForSelection.push({ connectionId: c.connectionId, person: { ...person, email: c.email ?? person.email, persona: classifyPersona(person.title)! } });
      continue;
    }
    let p: EnrichedPerson = person;
    if (person.needsEnrich && !person.email && deps.contacts && deps.pool && !deps.runState?.apolloOff) {
      try {
        p = await deps.pool.call(1, (ctx, accountId) => deps.contacts!.enrichPerson(person, ctx).then((e) => ({ ...e, enrichedBy: accountId })));
      } catch (err) {
        apolloOff(deps, err, out);
      }
    }
    if (!p.email && pattern) {
      const guess = predictEmail(p.name, pattern);
      if (guess) p = { ...p, email: guess, emailStatus: "predicted", emailSource: `company pattern "${pattern.pattern}@${pattern.domain}" from published ${pattern.examples.join(", ")}` };
    }
    const [ranked] = rankPeople([p], 1);
    if (!ranked) {
      out.contactsSkipped.push({ name: person.name, reason: "no way to reach them (no email or profile)" });
      continue;
    }
    if (index.duplicateOf(ranked)) {
      have += 1;
      out.contactsSkipped.push({ name: person.name, reason: `already in Connections (${index.duplicateOf(ranked)})` });
      continue;
    }
    toSave.push(ranked);
    index.add(ranked);
  }

  // Today's selection for this company: the best contact (priority order), preferring one with an email.
  const alreadySelected = deps.selections ? await deps.selections.get(company.key) : undefined;
  let assignee: MemberId | null = null;
  let selectIdx = -1;
  if (deps.selections && !alreadySelected) {
    assignee = nextAssignee(countsByMember(await deps.selections.forDay(day)));
    const pool = [...eligibleForSelection.map((e) => e.person), ...toSave];
    const best = pool.findIndex((p) => p.email) >= 0 ? pool.findIndex((p) => p.email) : pool.length ? 0 : -1;
    selectIdx = best - eligibleForSelection.length; // ≥ 0 → one of the new people
    if (best >= 0 && best < eligibleForSelection.length && assignee) {
      await recordSelection(deps, company, out, eligibleForSelection[best].connectionId, eligibleForSelection[best].person, assignee, day, at);
    }
  }

  const saved: DraftTarget[] = [];
  for (let i = 0; i < toSave.length; i++) {
    const ranked = toSave[i];
    const isSelected = i === selectIdx && assignee !== null;
    try {
      const created = await deps.connections.create(deps.config.contactOwner, toConnectionInput(ranked, company, day, isSelected ? { assignedTo: getMember(assignee!)?.name ?? assignee! } : {}));
      out.contactsSaved.push(ranked.name);
      if (isSelected) await recordSelection(deps, company, out, created.connectionId, ranked, assignee!, day, at);
      else saved.push({ connectionId: created.connectionId, name: ranked.name, title: ranked.title, ...(ranked.email ? { email: ranked.email } : {}), company });
    } catch (err) {
      out.contactsSkipped.push({ name: ranked.name, reason: `could not be saved (${err instanceof Error ? err.name : "error"})` });
      if (!(err instanceof Error && err.name === "ZodError")) throw err; // data-layer problems stop the company (retried later)
    }
  }

  // Drafts in all three mailboxes for EVERY contact saved: today's selection first (also completing drafts an
  // interrupted run did not finish), then the others. What does not fit in this run is finished by runPendingDrafts.
  if (!deps.drafts) return;
  out.drafts = [];
  out.draftsDeferred = 0;
  const selection = deps.selections ? await deps.selections.get(company.key) : undefined;
  if (selection) {
    if (timeLeft(deps) > DRAFT_TIME_MS) out.drafts.push(...(await createSelectionDrafts(deps, selection, company)));
    else out.draftsDeferred += 1;
  }
  for (const target of saved) {
    if (timeLeft(deps) > DRAFT_TIME_MS) out.drafts.push(...(await draftForContact(deps, target)));
    else out.draftsDeferred += 1;
  }
}

/** A saved contact a draft is written about. */
export interface DraftTarget {
  connectionId: string;
  name: string;
  title: string;
  email?: string;
  company: Pick<QualifiedCompany, "name" | "website" | "description">;
  /**
   * Present for a MANUALLY added connection: its description (Notes, then the suggested message) is the primary source of
   * the role. The draft then names that role, researches the company, and never falls back to a default role.
   */
  manual?: { notes?: string; message?: string; applyRole?: string };
  /** The Connection's Project Keywords (optional). Blank = the fixed template as approved. */
  projectKeyword?: string;
}

const GENERIC_TITLE_WORDS = new Set(["engineer", "developer", "intern", "internship", "software", "engineering", "associate", "junior", "senior"]);
const titleWords = (s: string) => new Set(s.toLowerCase().match(/[a-z0-9+#]{2,}/g) ?? []);

/** The company's own board opening that is the same role as the one the member named (for its stated requirements), if any. */
export function matchingBoardJob(title: string, jobs: readonly JobCandidate[]): JobCandidate | undefined {
  const want = titleWords(title);
  let best: { job: JobCandidate; score: number } | undefined;
  for (const job of jobs) {
    const have = titleWords(job.title);
    const shared = [...want].filter((w) => have.has(w));
    const specific = shared.filter((w) => !GENERIC_TITLE_WORDS.has(w));
    if (!specific.length || shared.length < Math.min(2, want.size)) continue;
    const score = shared.length * 2 + (job.description ? 3 : 0) - Math.abs(have.size - want.size);
    if (!best || score > best.score) best = { job, score };
  }
  return best?.job;
}

/**
 * One personalised draft per member in their OWN Gmail about one contact. Structured: the company's open job (Jobs) →
 * role template → that member's verified skills/projects → recipient/company personalisation → Nemotron writes the
 * body within it → validation (falls back to the deterministic template fill if anything is off) → the member's
 * signature with their LinkedIn/GitHub. Never sends. Already-created/sent drafts are skipped (ledger).
 */
export async function draftForContact(deps: Pick<PipelineDeps, "config" | "brain" | "drafts"> & Partial<Pick<PipelineDeps, "jobs" | "research" | "resumes" | "projects">>, t: DraftTarget): Promise<MemberDraftOutcome[]> {
  // The company's real openings already in Jobs. Each member gets the opening that fits THEIR verified skills.
  const known: EmailJob[] = [];
  // A manual connection names its own role: the Jobs sheet is not consulted (and not read) for it.
  const reading: RoleReading | undefined = t.manual ? roleForManual(t.manual) : undefined;
  try {
    if (deps.jobs && !reading) known.push(...jobsForCompany(await deps.jobs.list(), t.company.name));
  } catch {
    // no job context from Jobs: the company's own board is tried below
  }
  // The company's own website and careers board, read at most once per contact and only when something is missing.
  let researched: Promise<CompanyResearch | undefined> | undefined;
  // No company identity ("your company" fallback) and no website: there is nothing to research, and the fallback must never be
  // searched for as if it were a company name.
  const unknownCompany = isFallbackCompany(t.company.name) && !t.company.website;
  const research = () =>
    (researched ??= deps.research && !unknownCompany
      ? deps.research({ name: t.company.name, ...(t.company.website ? { website: t.company.website } : {}), ...(t.email ? { email: t.email } : {}) }).catch(() => undefined)
      : Promise.resolve(undefined));
  return distributeDrafts(
    { type: "contact", id: t.connectionId, ...(t.email ? { to: t.email } : {}) },
    {
      ...(deps.drafts!.members ? { members: deps.drafts!.members } : {}),
      createDraft: deps.drafts!.createDraft,
      isConnected: deps.drafts!.isConnected,
      ledger: deps.drafts!.ledger,
      compose: async (memberId) => {
        let job: EmailJob | undefined;
        let r: CompanyResearch | undefined;
        let review: string | undefined;
        if (reading) {
          // Manual connection: the description decides the role; the company's own site and careers board add the company
          // context and (when the same role is listed there) the real requirements.
          r = await research();
          if (reading.status === "found") {
            const board = matchingBoardJob(reading.role.title, r?.jobs ?? []);
            // The chosen Role to Apply is the role; old free-text notes only describe historical records that have none.
            const description = [t.manual?.applyRole ? undefined : t.manual?.notes?.trim(), board?.description].filter(Boolean).join("\n").slice(0, 4000);
            job = { title: reading.role.title, ...(reading.role.focus ? { focus: reading.role.focus } : {}), internship: reading.role.internship, ...(description ? { description } : {}) };
          } else {
            review = reading.status === "ambiguous" ? `review: several roles in the description (${reading.roles.join(" / ")}); neutral enquiry drafted` : "review: no role found in the description; neutral enquiry drafted";
          }
        } else {
          job = pickJobForMember(memberId, known);
          r = !job || !t.company.description ? await research() : undefined;
          if (!job && r) job = pickJobForMember(memberId, r.jobs.map(asEmailJob));
        }
        const website = t.company.website ?? r?.website;
        const description = t.company.description ?? r?.description;
        // Honest research report: a draft written without verified company facts is flagged for the member, and the pages
        // the facts came from are recorded with the draft (ledger detail).
        if (reading && unknownCompany) review = [review, "note: company name unknown; generic company wording was used"].filter(Boolean).join("; ");
        else if (reading && !t.company.description && (!r || r.status === "unavailable" || !(r.description || r.pages?.length))) review = [review, "review: company research unavailable; no company facts were used"].filter(Boolean).join("; ");
        else if (reading && r?.pages?.length) review = [review, `sources: ${r.pages.map((p) => p.url).join(" ")}`.slice(0, 450)].filter(Boolean).join("; ");
        const facts = r?.facts;
        const neutral = Boolean(reading) && !job;
        const plan = buildEmailPlan({
          memberId,
          company: { name: t.company.name, ...(website ? { website } : {}), ...(description ? { description } : {}), ...(facts?.length ? { facts } : {}) },
          person: { name: t.name, title: t.title },
          ...(t.email ? { recipientEmail: t.email } : {}),
          ...(job ? { job } : {}),
          ...(neutral ? { neutral: true } : {}),
        });
        let body: string;
        let subject = plan.subject;
        let projectNote: string | undefined;
        if (neutral) {
          // A neutral enquiry (role unknown) keeps its own claim-free wording: no approved template says anything about a role.
          body = assembleEmail(plan, composeFallback(plan));
        } else {
          // The member's approved fixed template (AI/ML or SDE by role). Only when the Connection has Project Keywords is the member's own
          // Project Library read, and only the project section can change (see fixed-template.ts).
          // One keyword field is shared by all three members: "[anni] ..." parts apply to that member only (lib/projects/member-keywords.ts).
          const keyword = keywordForMember(memberId, t.projectKeyword);
          const library = keyword && deps.projects ? await deps.projects(memberId).catch(() => null) : null;
          const email = composeFixedEmail({
            memberId,
            company: t.company.name,
            ...(plan.companyContext ? { companyContext: plan.companyContext } : {}),
            recipientName: t.name,
            ...(job ? { jobTitle: job.title, internship: Boolean(job.internship), ...(job.focus ? { roleFocus: job.focus } : {}), ...(job.description ? { roleText: job.description.slice(0, 600) } : {}) } : {}),
            ...(keyword ? { projectKeyword: keyword } : {}),
            library,
          });
          body = email.body;
          subject = email.subject;
          if (keyword) projectNote = email.projectSource === "library" ? `projects: ${email.projects.join(" + ")} (from keyword "${keyword.slice(0, 80)}")` : `projects: fixed template (${email.keptFixedBecause ?? "no match"})`;
        }
        // The member's mapped resume (manual connections only). Never a guess: unmapped / missing / unreadable = no attachment + a review flag.
        let attachment: DraftAttachment | undefined;
        let resumeNote: string | undefined;
        if (reading && job && deps.resumes) {
          const found = await deps.resumes(memberId, job.title).catch((): import("@/lib/gmail/attachment").ResumeResult => ({ status: "unreadable", reason: "lookup failed" }));
          const flag = (text: string) => (review = [review, `review: ${text}; no attachment`].filter(Boolean).join("; "));
          if (found.status === "attached") {
            attachment = found.attachment;
            if (found.note) resumeNote = `resume: ${found.note}`;
          } else if (found.status === "unmapped") flag(found.reason ? `no usable resume (${found.reason})` : "no resume is mapped to this role yet");
          else if (found.status === "missing") flag(`resume ${found.fileName} was not found in the member's uploads`);
          else if (found.status === "unreadable") flag(`the mapped resume could not be read (${found.reason})`);
        }
        const signature = deps.config.signatures?.[memberId];
        const note = [resumeNote, projectNote].filter(Boolean).join("; ");
        return { subject, body: signature ? `${body}\n\n-- \n${signature}` : body, ...(review ? { review } : {}), ...(note ? { note } : {}), ...(attachment ? { attachment } : {}) };
      },
    },
  );
}

async function recordSelection(deps: PipelineDeps, company: QualifiedCompany, out: CompanyOutcome, connectionId: string, p: RankedPerson, assignedTo: MemberId, day: string, at: Date) {
  const s: Selection = { companyKey: company.key, date: day, connectionId, assignedTo, contactName: p.name, ...(p.email ? { email: p.email } : {}), emailStatus: p.email ? p.emailStatus : "unavailable", createdAt: at.toISOString(), draftedFor: [] };
  await deps.selections!.put(s);
  out.selected = { connectionId, name: p.name, assignedTo, ...(p.email ? { email: p.email } : {}), emailStatus: s.emailStatus };
}

/** One personalised draft per member in their OWN Gmail for the selected contact. Never sends. */
export async function createSelectionDrafts(deps: PipelineDeps, selection: Selection, company: Pick<QualifiedCompany, "name" | "website" | "description">, title?: string): Promise<MemberDraftOutcome[]> {
  const role = title ?? (await deps.connections.list()).find((c) => c.connectionId === selection.connectionId)?.role ?? "";
  const outcomes = await draftForContact(deps, { connectionId: selection.connectionId, name: selection.contactName, title: role, ...(selection.email ? { email: selection.email } : {}), company });
  const drafted = [...new Set([...selection.draftedFor, ...outcomes.filter((o) => o.result === "created" || o.result === "already_drafted").map((o) => o.memberId)])];
  if (drafted.length !== selection.draftedFor.length && deps.selections) await deps.selections.put({ ...selection, draftedFor: drafted });
  return outcomes;
}

/** Relevant, fresher-realistic openings of one company → Jobs (as the configured job owner, Anni). */
async function saveCompanyJobs(deps: PipelineDeps, company: QualifiedCompany, out: CompanyOutcome, day: string) {
  const found: JobCandidate[] = [];
  for (const source of deps.jobSources) {
    try {
      found.push(...(await source.findCompanyJobs(company)).map((j) => ({ ...j, companyKey: company.key })));
    } catch (err) {
      out.warnings.push(err instanceof ProviderError ? `${err.provider}: ${err.kind}` : `${source.id}: unexpected error`);
    }
  }
  if (found.length === 0) return;
  await saveJobs(deps, found, out, day);
}

/** Nemotron relevance checks per run for titles the rules cannot place (the rest are left out, not guessed). */
const RELEVANCE_CHECKS_PER_RUN = 10;

interface SaveLimits {
  /** True once enough jobs are saved: nothing more is evaluated (saves Nemotron calls). */
  full?: () => boolean;
  /** A job that must not be taken (e.g. a second opening at the same company). */
  skip?: (j: JobCandidate) => boolean;
  onSaved?: (j: JobCandidate) => void;
}

async function saveJobs(deps: PipelineDeps, found: readonly JobCandidate[], out: Pick<CompanyOutcome, "jobsSaved" | "jobsSkipped">, day: string, limits: SaveLimits = {}) {
  const index = JobIndex.from(await deps.jobs.list());
  const brain = brainOf(deps);
  deps.runState ??= {};
  for (const job of found) {
    if (limits.full?.()) break;
    const employment = classifyEmployment(job.title, job.employment);
    if (employment !== "internship" && employment !== "full_time") {
      out.jobsSkipped.push({ name: job.title, reason: `employment type ${employment}` });
      continue;
    }
    if (limits.skip?.(job)) continue;
    const dup = index.duplicateOf(job);
    if (dup) {
      out.jobsSkipped.push({ name: job.title, reason: `already in Jobs (${dup})` });
      continue;
    }
    // Rules decide clear titles; the brain (Nemotron) only decides titles the rules cannot place, within a budget.
    if (ruleVerdict(job.title).verdict === "unsure") {
      const left = deps.runState.relevanceChecksLeft ?? RELEVANCE_CHECKS_PER_RUN;
      if (left <= 0) {
        out.jobsSkipped.push({ name: job.title, reason: "unclear title; not checked (relevance budget for this run used)" });
        continue;
      }
      deps.runState.relevanceChecksLeft = left - 1;
    }
    const verdict = await brain.isRelevantJob(job);
    if (!verdict.relevant) {
      out.jobsSkipped.push({ name: job.title, reason: verdict.reason });
      continue;
    }
    try {
      const res = await deps.jobs.create(deps.config.jobOwner, toJobInput(job, day));
      index.add(job);
      if ("created" in res) {
        out.jobsSaved.push(job.title);
        limits.onSaved?.(job);
      } else out.jobsSkipped.push({ name: job.title, reason: "already in Jobs (url)" });
    } catch (err) {
      if (err instanceof Error && err.name === "ZodError") out.jobsSkipped.push({ name: job.title, reason: "invalid posting data" });
      else throw err;
    }
  }
}

// ---- scheduler tick -------------------------------------------------------------------------------------

export type TickResult =
  | { ran: false; reason: "disabled" | "discovery_off" | "outside_window" | "batch_complete" }
  | { ran: false; reason: "contact_limit"; contacts: number; limit: number }
  | { ran: false; reason: "paused"; resumeAt?: number; pauseReason?: string }
  | { ran: true; window: ActiveWindow; processed: CompanyOutcome[]; remaining: number; discovery?: DiscoveryResult; pausedUntil?: number; failed: string[]; notified?: boolean };

/** Notifies all three members once per local day that the contact limit is reached. No export, no deletion. */
async function notifyContactLimit(deps: PipelineDeps, day: string, count: number): Promise<void> {
  const key = `${day}#limit-notified`;
  if (!deps.notifier || (await deps.ledger.get(key)) > 0) return;
  await deps.ledger.add(key, 1);
  await deps.notifier.notifyTeam({
    title: `Network Finder paused: ${count} connections`,
    body: `Connections reached the ${deps.config.contactLimit}-contact limit. No new contacts will be added until you export or tidy the list yourself. Nothing was exported or deleted.`,
    tag: `nf-limit-${day}`,
  });
}

/**
 * One scheduler call inside a batch window: tops up the queue from discovery if needed, then processes up to
 * `maxCompaniesPerTick` companies. When the window's 10 companies are done (or no more can be found), ONE
 * summary notification goes to the team.
 */
export async function runBatchTick(deps: PipelineDeps): Promise<TickResult> {
  if (!deps.config.enabled) return { ran: false, reason: "disabled" };
  // Members add connections by hand: no company/people discovery and no automatic connection creation unless re-enabled.
  if (!deps.config.connectionDiscovery) return { ran: false, reason: "discovery_off" };
  const at = now(deps);
  const window = activeWindow(at, deps.config.timeZone);
  if (!window) return { ran: false, reason: "outside_window" };
  const count = (await deps.connections.list()).length;
  if (count >= deps.config.contactLimit) {
    await notifyContactLimit(deps, window.date, count);
    return { ran: false, reason: "contact_limit", contacts: count, limit: deps.config.contactLimit };
  }
  const state = await deps.queue.state(at.getTime());
  if (state.paused) return { ran: false, reason: "paused", resumeAt: state.pausedUntil, pauseReason: state.reason };
  let remaining = deps.config.batchSize - (await deps.ledger.get(window.key));
  if (remaining <= 0) return { ran: false, reason: "batch_complete" };

  const result: Extract<TickResult, { ran: true }> = { ran: true, window, processed: [], remaining, failed: [] };
  // Queued companies go first: discovery can take most of a run, so it runs first only when nothing is queued.
  if (state.pending === 0) result.discovery = await discoverCompanies(deps, remaining);

  for (let i = 0; i < deps.config.maxCompaniesPerTick && remaining > 0; i++) {
    // Not enough time left in this run for a whole company: it stays queued for the next run.
    if (timeLeft(deps) < COMPANY_TIME_MS) break;
    const t = now(deps).getTime();
    const item = await deps.queue.claim(t);
    if (!item) break;
    try {
      const out = await processCompany(deps, item.payload.company);
      result.processed.push(out);
      await deps.queue.complete(item.id);
      remaining = deps.config.batchSize - (await deps.ledger.add(window.key, 1));
      await deps.ledger.add(`${window.key}#contacts`, out.contactsSaved.length);
      await deps.ledger.add(`${window.key}#jobs`, out.jobsSaved.length);
      await deps.ledger.add(`${window.key}#selected`, out.selected ? 1 : 0);
      await deps.ledger.add(`${window.key}#drafts`, (out.drafts ?? []).filter((d) => d.result === "created").length);
      if (out.limitReached) {
        await notifyContactLimit(deps, window.date, (await deps.connections.list()).length);
        break;
      }
    } catch (err) {
      if (err instanceof ApolloPoolExhausted) {
        // Only reachable if a future step makes Apollo mandatory again; today Apollo problems are warnings.
        await deps.queue.retry(item.id, t, Math.max(0, err.resumeAt - t), "apollo_exhausted", { countAttempt: false });
        await deps.queue.pause(err.resumeAt, "apollo_exhausted");
        result.pausedUntil = err.resumeAt;
        break;
      }
      const reason = err instanceof ProviderError ? `${err.provider}: ${err.kind}` : err instanceof Error ? err.name : "error";
      // A site's rate limit is not the company's fault: wait as asked, without using up an attempt.
      const rateLimited = err instanceof ProviderError && err.kind === "rate_limited";
      const status = await deps.queue.retry(item.id, t, err instanceof ProviderError && err.retryAt ? Math.max(0, err.retryAt - t) : backoffDelay(item.attempts + 1), reason, rateLimited ? { countAttempt: false } : {});
      if (status === "failed") {
        result.failed.push(item.payload.company.key);
        const rec = await deps.registry.get(item.payload.company.key);
        if (rec) await deps.registry.put({ ...rec, status: "failed" });
      }
    }
  }
  result.remaining = remaining;

  // Top up the queue for the next calls only with time to spare (never at the expense of queued work).
  if (!result.discovery && remaining > 0 && timeLeft(deps) > DISCOVERY_TIME_MS) {
    const pending = (await deps.queue.state(now(deps).getTime())).pending;
    if (pending < remaining) result.discovery = await discoverCompanies(deps, remaining - pending);
  }

  // One summary per batch window: when its 10 are done, or when nothing more can be found for it.
  const doneCount = await deps.ledger.get(window.key);
  const exhausted = remaining > 0 && result.processed.length === 0 && (result.discovery?.enqueued.length ?? 0) === 0 && (await deps.queue.state(now(deps).getTime())).pending === 0;
  if (deps.notifier && doneCount > 0 && (remaining <= 0 || exhausted) && (await deps.ledger.get(`${window.key}#notified`)) === 0) {
    await deps.ledger.add(`${window.key}#notified`, 1);
    const [contacts, jobs, selected, drafts] = await Promise.all(["contacts", "jobs", "selected", "drafts"].map((k) => deps.ledger.get(`${window.key}#${k}`)));
    await deps.notifier.notifyTeam({
      title: `Network Finder batch ${window.index + 1}/${BATCH_WINDOWS.length}: ${doneCount} ${doneCount === 1 ? "company" : "companies"}${remaining > 0 ? " (partial)" : ""}`,
      body: `${contacts} new contacts, ${selected} selected for outreach, ${drafts} Gmail drafts created, ${jobs} jobs added. Nothing was sent.`,
      tag: `nf-batch-${window.key}`,
    });
    result.notified = true;
  }
  return result;
}

/**
 * A new manual or imported Connection is not drafted at once: its three member drafts become eligible this long after the Connection was created
 * (its saved CreatedAt in the Connections sheet, so the delay survives restarts and is the same on every later run; no timer is kept anywhere).
 */
export const DRAFT_DELAY_MS = 10 * 60_000;

/**
 * The automatic drafting worker (runs on every scheduled call). Every "Not Connected" connection that should be
 * drafted — Network Finder contacts of the last `days` days, and MANUALLY added connections with an email, of ANY age (they never age out:
 * a member's Connection stays in the queue until it has its drafts; `manualDays` can still limit this for a one-off run) — gets one draft in EACH member's own mailbox (one ledger record per connection + mailbox):
 *  - created or sent = done (a sent draft is never written again);
 *  - a member without Gmail gets a "skipped" record once and is retried automatically after reconnecting;
 *  - a failure stays retryable on later runs.
 * Manual connections go first (so they are drafted within one or two runs), then today's selections, then the oldest.
 * A manual/imported connection waits DRAFT_DELAY_MS after it was created. There is no cap on how many unsent drafts a member's Gmail may hold:
 * drafting never depends on a Gmail draft count.
 */
export async function runPendingDrafts(deps: PipelineDeps, options: { days?: number; manualDays?: number; limit?: number; manualOnly?: boolean } = {}): Promise<{ checked: number; created: number; remaining: number }> {
  const none: { checked: number; created: number; remaining: number } = { checked: 0, created: 0, remaining: 0 };
  if (!deps.drafts) return none;
  const members = deps.drafts.members ?? MEMBER_IDS;
  const connected = new Set<MemberId>();
  const loadConnected = async () => {
    for (const m of members) if (await deps.drafts!.isConnected(m)) connected.add(m);
  };

  const at = now(deps).getTime();
  const cutoff = new Date(at - (options.days ?? 3) * 86_400_000).toISOString();
  // Manual Connections have NO age limit by default: "" is below every timestamp, so `createdAt >= manualCutoff` always holds.
  const manualCutoff = options.manualDays === undefined ? "" : new Date(at - options.manualDays * 86_400_000).toISOString();
  const delayMs = deps.config.draftDelayMs ?? DRAFT_DELAY_MS;
  // 0 = no delay at all (never compared, so a Connection created during this very run is not held back by clock rounding).
  const readyBefore = delayMs > 0 ? new Date(at - delayMs).toISOString() : null;
  let snapshot: Map<string, { status: string; detail?: string }> | null = null;
  const statusOf = async (connectionId: string, m: MemberId) => {
    const key = draftKey({ type: "contact", id: connectionId }, m);
    return (snapshot ? snapshot.get(key) : await deps.drafts!.ledger.get(key))?.status;
  };
  /** member -> recipients that already have an unsent ("created", flagged or not) or sent draft from that member, on ANY Connection: never replaced. */
  const drafted = new Map<MemberId, Set<string>>();
  /** This mailbox needs nothing more for now. */
  const settled = async (connectionId: string, m: MemberId, email?: string) => {
    const s = await statusOf(connectionId, m);
    if (s === "created" || s === "sent") return true;
    // Never a replacement draft for a recipient who already has a valid pending (or sent) draft from this member, even under another Connection.
    if (email && drafted.get(m)?.has(email)) return true;
    return !connected.has(m) && s !== undefined; // not connected: settled once it has a record (skipped)
  };
  const hasFailed = (connectionId: string) => (snapshot ? members.some((m) => snapshot?.get(draftKey({ type: "contact", id: connectionId }, m))?.status === "failed") : false);
  let selectedIds = new Map<string, Selection>();
  const wanted = (c: Connection) =>
    c.status === "Not Connected" &&
    (isNetworkFinderEntry(c) ? !options.manualOnly && c.createdAt >= cutoff : Boolean(c.email?.trim()) && c.createdAt >= manualCutoff && (readyBefore === null || c.createdAt <= readyBefore));
  const allConnections = await deps.connections.list();
  let recent = allConnections.filter(wanted);
  // OUTREACH IMPORT SWITCH OFF: imported Connections are skipped (not touched) in this pass; manual ones are drafted exactly as before.
  if (deps.importedDraftable && recent.some(isOutreachImportedConnection) && !(await deps.importedDraftable().catch(() => false))) recent = recent.filter((c) => !isOutreachImportedConnection(c));
  const emailById = new Map(allConnections.flatMap((c) => (c.email?.trim() ? ([[c.connectionId, c.email.trim().toLowerCase()]] as const) : [])));
  // Nothing to draft: no Gmail-account, draft-ledger or selection reads at all (a quiet cycle stays cheap).
  if (!recent.length) return none;
  await loadConnected();
  snapshot = deps.drafts.snapshot ? new Map(await deps.drafts.snapshot()) : null;
  if (snapshot) {
    for (const c of allConnections) {
      const email = c.email?.trim().toLowerCase();
      if (!email) continue;
      for (const m of members) {
        const e = snapshot.get(draftKey({ type: "contact", id: c.connectionId }, m));
        if (e && (e.status === "sent" || e.status === "created")) (drafted.get(m) ?? drafted.set(m, new Set()).get(m)!).add(email);
      }
    }
  }
  selectedIds = new Map((deps.selections ? await deps.selections.all() : []).map((s) => [s.connectionId, s]));
  // Who added it: a member by hand (0) first, then Outreach Database imports (1), then Network Finder contacts (2). Within each group the oldest first.
  // Without this, a member's new Connection waited behind every older imported Connection that still needed a draft from someone.
  const origin = (c: Connection) => (isNetworkFinderEntry(c) ? 2 : isOutreachImportedConnection(c) ? 1 : 0);
  const contacts = recent
    .sort(
      (a, b) =>
        origin(a) - origin(b) ||
        // A connection whose last attempt failed waits behind the ones never tried, so one broken record cannot block the rest.
        Number(hasFailed(a.connectionId)) - Number(hasFailed(b.connectionId)) ||
        Number(selectedIds.has(b.connectionId)) - Number(selectedIds.has(a.connectionId)) ||
        a.createdAt.localeCompare(b.createdAt),
    );
  const pending: Connection[] = [];
  for (const c of contacts) {
    for (const m of members) {
      if (!(await settled(c.connectionId, m, c.email?.trim().toLowerCase()))) {
        pending.push(c);
        break;
      }
    }
  }

  const registry = await deps.registry.all();
  const companyOf = (c: Connection) => {
    const s = selectedIds.get(c.connectionId);
    const rec = (s && registry.find((r) => r.key === s.companyKey)) || registry.find((r) => r.name.trim().toLowerCase() === (c.company ?? "").trim().toLowerCase());
    // A Company URL the member typed is the research starting point, ahead of any discovered website.
    const website = c.companyUrl || rec?.website;
    // An imported Outreach Database contact carries the company's own published description (Part 1 research) in its notes.
    const description = /^Company description \(from the company's website\): (.+)$/m.exec(c.notes ?? "")?.[1]?.trim();
    return { name: rec?.name || c.company?.trim() || "your company", ...(website ? { website } : {}), ...(description ? { description: description.slice(0, 400) } : {}) };
  };
  // Every member's mailbox (the fan-out skips members without Gmail); the snapshot keeps ledger reads to one per run.
  const runDeps: PipelineDeps = {
    ...deps,
    drafts: {
      ...deps.drafts,
      members,
      isConnected: async (m) => connected.has(m),
      ledger: {
        get: async (key) => {
          const own = snapshot ? snapshot.get(key) : await deps.drafts!.ledger.get(key);
          if (own?.status === "created" || own?.status === "sent") return own;
          // A recipient who already has a valid pending (or sent) draft from this member, on ANOTHER Connection (existing, or made earlier in this
          // same run), gets no replacement: reported as already drafted, so nothing is composed, created or recorded for it.
          const m = /^contact:(.+):([a-z]+)$/.exec(key);
          const email = m ? emailById.get(m[1]) : undefined;
          return email && drafted.get(m![2] as MemberId)?.has(email) ? { status: "created" } : own;
        },
        record: async (e) => {
          await deps.drafts!.ledger.record(e);
          snapshot?.set(e.draftKey, { status: e.status, detail: e.detail });
          const email = e.status === "created" ? emailById.get(e.itemId) : undefined;
          if (email) (drafted.get(e.memberId) ?? drafted.set(e.memberId, new Set()).get(e.memberId)!).add(email);
        },
      },
    },
  };
  const result: { checked: number; created: number; remaining: number } = { checked: 0, created: 0, remaining: pending.length };
  for (const c of pending.slice(0, options.limit ?? 5)) {
    if (timeLeft(deps) < DRAFT_TIME_MS) break;
    const s = selectedIds.get(c.connectionId);
    const outcomes = s
      ? await createSelectionDrafts(runDeps, s, companyOf(c), c.role ?? "")
      : await draftForContact(runDeps, {
          connectionId: c.connectionId,
          name: c.name,
          title: c.role ?? "",
          ...(c.email ? { email: c.email } : {}),
          company: companyOf(c),
          ...(isNetworkFinderEntry(c) ? {} : { manual: { ...(c.notes ? { notes: c.notes } : {}), ...(c.message ? { message: c.message } : {}), ...(c.applyRole ? { applyRole: c.applyRole } : {}) } }),
          ...(c.projectKeyword ? { projectKeyword: c.projectKeyword } : {}),
        });
    result.checked += 1;
    result.remaining -= 1;
    result.created += outcomes.filter((o) => o.result === "created").length;
  }
  return result;
}

// ---- re-checks and the daily job search ------------------------------------------------------------------

/** Re-checks previously processed companies for NEW openings (no new contacts, no Apollo credits). */
export async function recheckCompanyJobs(deps: PipelineDeps, limit: number): Promise<{ checked: number; jobsSaved: string[]; warnings: string[] }> {
  const at = now(deps);
  const day = dateInTimezone(at, deps.config.timeZone);
  const due = dueForJobRecheck(await deps.registry.all(), at.getTime(), deps.config.jobRecheckIntervalMs).slice(0, limit);
  const total = { checked: 0, jobsSaved: [] as string[], warnings: [] as string[] };
  for (const rec of due) {
    const company = { ...rec, key: rec.key, regionGroup: rec.country === "US" ? "us" : "international", score: 0 } as QualifiedCompany;
    const out: CompanyOutcome = { companyKey: rec.key, peopleFound: 0, contactsSaved: [], contactsSkipped: [], jobsSaved: [], jobsSkipped: [], warnings: [] };
    await saveCompanyJobs(deps, company, out, day);
    await deps.registry.put({ ...rec, lastJobCheckAt: at.toISOString(), jobsSaved: rec.jobsSaved + out.jobsSaved.length });
    total.checked += 1;
    total.jobsSaved.push(...out.jobsSaved);
    total.warnings.push(...out.warnings);
  }
  return total;
}

/** One day's job search for one kind of job: what was saved and why the rest was not. */
export interface DailyKindReport {
  saved: string[];
  /** The day's target for this kind (unchanged: 15) and how many are still missing after this scan (target − saved today). */
  target: number;
  shortfall: number;
  /** Funnel for this scan: listings the sources returned → valid for this kind → rejected / uncertain / eligible → not a duplicate → allocated → saved. */
  discovered: number;
  parsed: number;
  eligible: number;
  /** Eligible, but in a recency window that is not open yet for this kind. */
  deferred: number;
  duplicates: number;
  allocated: number;
  /** Saved jobs whose listing states a B.Tech / B.E.-compatible degree AND the 2027 batch (the rest say neither is excluded). */
  educationVerified: number;
  /** The recency window open to this kind after this scan (1 = newest 0–7 days … 6 = 91–120 days). */
  window: number;
  /** Per recency window: eligible jobs seen and jobs saved in this scan. */
  byWindow: Record<number, { eligible: number; saved: number }>;
  boardsRead: number;
  boardsFailed: number;
  /** Listings on the boards read, before any filtering. */
  listed: number;
  considered: number;
  rejected: number;
  uncertain: number;
  /** Rejection reasons, counted (e.g. "paid portal", "below the minimum pay"). */
  reasons: Record<string, number>;
}

const payLabel = (j: JobCandidate): string | undefined => {
  if (j.salaryText) return j.salaryText;
  const s = j.salary;
  if (!s || !s.currency || !s.period) return undefined;
  const fmt = (n: number) => n.toLocaleString("en-US", { maximumFractionDigits: 0 });
  const range = s.min && s.max && s.min !== s.max ? `${fmt(s.min)}-${fmt(s.max)}` : fmt((s.max ?? s.min)!);
  return `${s.currency} ${range}/${s.period === "year" ? "yr" : s.period === "month" ? "mo" : "hr"}`;
};

/** A seeded board as the company record the board source reads (its careers link names the board). */
const seedCompany = (b: SeedBoard) => ({ key: b.token, name: b.name, careersUrl: boardUrl(b), regionGroup: "international", score: 0 }) as unknown as QualifiedCompany;

const reasonKey = (r: string) => r.replace(/[₹$€£]?\d[\d,.]*/g, "N").replace(/\(.*?\)/g, "").replace(/\s+/g, " ").trim().slice(0, 60);

// ---- the daily job search: progressive recency windows over the REMAINING quota -------------------------------------

const funnelKey = (day: string, kind: "internship" | "full_time") => `${day}#funnel-${kind === "internship" ? "internship" : "full-time"}`;

/**
 * One kind's state for the day, kept in NF_State (one small row per kind per day, so it resets by itself at midnight local
 * time and survives restarts): the recency window currently open (`w`), the slices of the board list read since it opened
 * (`n`), the number of scans, and the cumulative funnel counts.
 */
interface DayState {
  scans: number;
  /** Newest-to-oldest: windows 1..w are open to this kind. */
  w: number;
  n: number;
  raw: Record<string, unknown>;
}

async function readDayState(deps: PipelineDeps, day: string, kind: "internship" | "full_time"): Promise<DayState> {
  let raw: Record<string, unknown> = {};
  try {
    raw = JSON.parse((await deps.ledger.getNote?.(funnelKey(day, kind))) ?? "{}") as Record<string, unknown>;
  } catch {
    raw = {};
  }
  const num = (k: string, d: number) => (typeof raw[k] === "number" ? (raw[k] as number) : d);
  return { scans: num("scans", 0), w: Math.min(LAST_WINDOW, Math.max(1, num("w", 1))), n: num("n", 0), raw };
}

/** Adds this scan to the day's cumulative funnel and stores it with the (possibly advanced) window cursor. Never stops the search. */
async function recordFunnel(deps: PipelineDeps, day: string, kind: "internship" | "full_time", r: DailyKindReport, state: DayState): Promise<void> {
  if (!deps.ledger.setNote) return;
  try {
    const prev = state.raw;
    const n = (k: string) => (typeof prev[k] === "number" ? (prev[k] as number) : 0);
    const reasons = { ...((prev.reasons as Record<string, number> | undefined) ?? {}) };
    for (const [k, v] of Object.entries(r.reasons)) reasons[k] = (reasons[k] ?? 0) + v;
    const top = Object.fromEntries(Object.entries(reasons).sort((a, b) => b[1] - a[1]).slice(0, 10));
    const windows = { ...((prev.windows as Record<string, { eligible: number; saved: number }> | undefined) ?? {}) };
    for (const [w, c] of Object.entries(r.byWindow)) windows[w] = { eligible: (windows[w]?.eligible ?? 0) + c.eligible, saved: (windows[w]?.saved ?? 0) + c.saved };
    await deps.ledger.setNote(
      funnelKey(day, kind),
      JSON.stringify({
        scans: state.scans, w: state.w, n: state.n, boardsRead: n("boardsRead") + r.boardsRead, boardsFailed: n("boardsFailed") + r.boardsFailed, listed: n("listed") + r.listed,
        discovered: n("discovered") + r.discovered, parsed: n("parsed") + r.parsed, rejected: n("rejected") + r.rejected, uncertain: n("uncertain") + r.uncertain,
        eligible: n("eligible") + r.eligible, deferred: n("deferred") + r.deferred, duplicates: n("duplicates") + r.duplicates, allocated: n("allocated") + r.allocated,
        saved: n("saved") + r.saved.length, educationVerified: n("educationVerified") + r.educationVerified, windows, reasons: top,
      }),
    );
  } catch {
    // Bookkeeping only.
  }
}

/**
 * The daily job search. For EACH of internships and full-time roles (independent counters, independent window cursors) the
 * target is 15 = 5 per member, spread 5 India + up to 10 worldwide-remote. Only the REMAINING quota is searched:
 *  - a kind whose total is reached is not searched at all (the other continues alone);
 *  - jobs are taken newest first by ORIGINAL posting date, in windows 0–7, 8–15, 16–30, 31–60, 61–90, 91–120 days. Window 1 is
 *    open from the start of the day; the next window opens only after a complete sweep of the board list leaves this kind's
 *    quota unmet (state kept in NF_State, so a restart neither repeats nor skips a window);
 *  - every job must pass the common eligibility rules (2027 B.Tech / B.E., worldwide remote or India, pay, role, not a paid
 *    portal, posted within 120 days). A bucket with too few genuinely qualifying jobs stays short: the quota never lowers the bar.
 * Counted per local day, so repeated calls never exceed the targets.
 */
export async function runDailyJobSearch(deps: PipelineDeps): Promise<{ internships: string[]; fullTime: string[]; warnings: string[]; report?: Record<string, DailyKindReport> }> {
  const at = now(deps);
  const day = dateInTimezone(at, deps.config.timeZone);
  const ctx: EvalContext = { nowMs: at.getTime(), timeZone: deps.config.timeZone };
  const result = { internships: [] as string[], fullTime: [] as string[], warnings: [] as string[], report: {} as Record<string, DailyKindReport> };
  const plan = [
    { kind: "internship" as const, target: deps.config.dailyInternships, into: result.internships },
    { kind: "full_time" as const, target: deps.config.dailyFullTime, into: result.fullTime },
  ];
  const states = { internship: await readDayState(deps, day, "internship"), full_time: await readDayState(deps, day, "full_time") };
  // Both kinds read the SAME slice of boards in a run (the second kind reuses the first's listings); the slice is a persisted counter.
  const cursor = Math.max(states.internship.scans, states.full_time.scans);
  for (const step of plan) {
    const keys = jobLedgerKeys(day, step.kind);
    const perBucket = Math.max(1, Math.floor(step.target / 3));
    const savedBefore = await deps.ledger.get(keys.total);
    if (savedBefore >= step.target) continue; // this kind is done for the day: not searched at all
    const state = states[step.kind];
    const capacity: Capacity = { regionUsed: {}, memberUsed: {}, companiesUsed: new Set<string>() };
    for (const r of REGIONS) capacity.regionUsed[r] = await deps.ledger.get(keys.region(r));
    for (const m of MEMBER_IDS) capacity.memberUsed[m] = await deps.ledger.get(keys.member(m));
    if (MEMBER_IDS.every((m) => (capacity.memberUsed[m] ?? 0) >= perBucket)) continue;
    // Supply: the official boards seeded in config/job-boards.ts (independent of people discovery) plus any company the
    // registry already knows.
    const stats: SearchStats = { boardsRead: 0, boardsFailed: 0, listed: 0 };
    const seeded = (deps.seedBoards ?? []).map(seedCompany);
    const seededKeys = new Set(seeded.map((s) => s.key));
    const registered = (await deps.registry.all())
      .filter((r) => (r.website || r.careersUrl) && !seededKeys.has(r.key))
      .map((r) => ({ ...r, regionGroup: r.country === "US" ? "us" : "international", score: 0 }) as QualifiedCompany);
    const known = [...seeded, ...registered];
    const found: JobCandidate[] = [];
    for (const source of deps.jobSources) {
      if (!source.searchJobs) continue;
      try {
        found.push(
          ...(await source.searchJobs({
            keywords: TARGET_ROLES,
            employment: step.kind,
            limit: step.target - savedBefore,
            companies: known,
            stats,
            cursor,
            // Details (description, posted pay) are fetched only for listings that can still qualify.
            accept: (j) => evaluateJob(j, step.kind, ctx).verdict !== "reject",
            confirm: (j) => evaluateJob(j, step.kind, ctx).verdict === "qualifies",
            ...(deps.runState?.deadline ? { deadline: deps.runState.deadline } : {}),
          })),
        );
      } catch (err) {
        result.warnings.push(err instanceof ProviderError ? `${err.provider}: ${err.kind}` : `${source.id}: unexpected error`);
      }
    }

    const report: DailyKindReport = {
      saved: [], target: step.target, shortfall: Math.max(0, step.target - savedBefore), discovered: found.length, parsed: 0, considered: 0, rejected: 0, uncertain: 0, eligible: 0, deferred: 0, duplicates: 0, allocated: 0, educationVerified: 0,
      boardsRead: stats.boardsRead, boardsFailed: stats.boardsFailed, listed: stats.listed, window: state.w, byWindow: {}, reasons: {},
    };
    const bump = (reason: string) => (report.reasons[reason] = (report.reasons[reason] ?? 0) + 1);
    const slot = (w: number) => (report.byWindow[w] ??= { eligible: 0, saved: 0 });
    // The same job from several sources counts once (the official source wins); the Jobs sheet is checked later.
    const scanIndex = JobIndex.from([]);
    const candidates: EvaluatedJob[] = [];
    const ranked = [...found].sort((a, b) => TIER_RANK[sourceTier(b)] - TIER_RANK[sourceTier(a)]);
    for (const job of ranked) {
      if (classifyEmployment(job.title, job.employment) !== step.kind) continue;
      if (scanIndex.duplicateOf(job)) {
        bump("same job returned by more than one source");
        continue;
      }
      scanIndex.add(job);
      report.parsed += 1;
      report.considered += 1;
      const evaluation = evaluateJob(job, step.kind, ctx);
      if (evaluation.verdict === "reject") report.rejected += 1;
      else if (evaluation.verdict === "uncertain") report.uncertain += 1;
      if (evaluation.verdict !== "qualifies") for (const reason of evaluation.reasons) bump(reasonKey(reason));
      if (evaluation.verdict === "qualifies" && evaluation.region && evaluation.window) {
        // A title the rules cannot place ("Renewals Associate") is not a software/data role. Deciding it here, once, keeps it
        // from taking an allocation slot (and an AI-judge call) on every 5-minute scan.
        if (ruleVerdict(job.title).verdict === "unsure") {
          report.rejected += 1;
          bump("title is not a recognised software/data role");
          continue;
        }
        slot(evaluation.window).eligible += 1;
        candidates.push({ job, evaluation: { ...evaluation, region: evaluation.region } });
      }
    }
    report.eligible = candidates.length;

    // Only the windows opened so far are searched; an eligible job in an older window waits for its window to open.
    const open = candidates.filter((c) => (c.evaluation.window ?? LAST_WINDOW + 1) <= state.w);
    report.deferred = candidates.length - open.length;

    // The Jobs sheet is read only when something is open: duplicates and "one opening per company per day" need it, nothing else does.
    let existing: Job[] = [];
    if (open.length) {
      existing = await deps.jobs.list();
      const jobType = step.kind === "internship" ? "Internship" : "Full-time";
      const usedCompanies = new Set<string>();
      for (const j of existing) if (j.jobType === jobType && /Found by Network Finder/.test(j.description ?? "") && (j.description ?? "").includes(` on ${day}.`)) usedCompanies.add(j.company.trim().toLowerCase());
      capacity.companiesUsed = usedCompanies;
    }
    const index = JobIndex.from(existing);
    const fresh = open.filter((c) => !index.duplicateOf(c.job));
    report.duplicates = open.length - fresh.length;

    const brain = brainOf(deps);
    deps.runState ??= {};
    try {
      let pool = fresh;
      for (let round = 0; round < 3 && pool.length; round++) {
        const assignments = allocate(pool, capacity, MEMBER_IDS, perBucket, perBucket);
        if (!assignments.length) break;
        report.allocated += assignments.length;
        const failed = new Set<JobCandidate>();
        for (const a of assignments) {
          const memberName = getMember(a.memberId)?.name ?? a.memberId;
          const release = (why: string) => {
            // Every allocated-but-not-saved job says why (shown in the funnel), so a shortfall is never silent.
            bump(`released: ${why}`);
            capacity.regionUsed[a.region] = (capacity.regionUsed[a.region] ?? 1) - 1;
            capacity.memberUsed[a.memberId] = (capacity.memberUsed[a.memberId] ?? 1) - 1;
            capacity.companiesUsed = new Set([...capacity.companiesUsed].filter((c) => c !== a.job.companyName.trim().toLowerCase()));
            failed.add(a.job);
          };
          // Titles the rules cannot place are decided by the brain, within a per-run budget (as for every saved job).
          if (ruleVerdict(a.job.title).verdict === "unsure") {
            const left = deps.runState.relevanceChecksLeft ?? RELEVANCE_CHECKS_PER_RUN;
            if (left <= 0) {
              release("relevance-check budget used up");
              continue;
            }
            deps.runState.relevanceChecksLeft = left - 1;
            if (!(await brain.isRelevantJob(a.job)).relevant) {
              release("judged not a software/data role");
              continue;
            }
          }
          try {
            const notes = [...a.evaluation.notes, ...(a.fit.matched.length ? [`matches ${memberName} skills: ${a.fit.matched.join(", ")}`] : [`low skill match for ${memberName} (not enough verified skills for this role)`])];
            const res = await deps.jobs.create(a.memberId, toJobInput(a.job, day, { assignedTo: memberName, notes, workplace: a.evaluation.workplace, pay: payLabel(a.job) }));
            if (!("created" in res)) {
              index.add(a.job); // already in Jobs (same link): not picked again this run
              release("already in Jobs (same link)");
              continue;
            }
            index.add(a.job);
            capacity.companiesUsed = new Set([...capacity.companiesUsed, a.job.companyName.trim().toLowerCase()]);
            report.saved.push(a.job.title);
            if (a.evaluation.educationVerified) report.educationVerified += 1;
            if (a.evaluation.window) slot(a.evaluation.window).saved += 1;
            step.into.push(a.job.title);
            // Only now that the row is saved: queue the notification for the other two members (never for a rejected or duplicate job).
            await queueJobAlert(deps.ledger, { jobId: res.created.jobId, creator: a.memberId, company: res.created.company, role: res.created.jobRole, jobType: res.created.jobType, ...(res.created.workMode ? { workMode: res.created.workMode } : {}) });
            // Counted as each job is saved, so an interrupted run keeps its progress and never repeats it.
            await deps.ledger.add(keys.total, 1);
            await deps.ledger.add(keys.region(a.region), 1);
            await deps.ledger.add(keys.member(a.memberId), 1);
          } catch (err) {
            if (err instanceof Error && err.name === "ZodError") {
              release("failed validation");
              continue;
            }
            throw err;
          }
        }
        if (!failed.size) break;
        pool = pool.filter((c) => !failed.has(c.job) && !index.duplicateOf(c.job));
      }
    } finally {
      // Progress is stored even when the run is cut short: the scan count, the window cursor and the funnel.
      report.shortfall = Math.max(0, step.target - savedBefore - report.saved.length);
      const read = stats.boardsRead + stats.boardsFailed > 0 || report.discovered > 0;
      if (read) {
        state.scans += 1;
        const remainingNow = step.target - savedBefore - report.saved.length;
        if (remainingNow > 0) {
          state.n += 1;
          // A whole sweep of the board list has now been read with this kind's quota still unmet: open the next-older window.
          if (state.n >= sweepScans(known) && state.w < LAST_WINDOW) {
            state.w += 1;
            state.n = 0;
          }
        }
        report.window = state.w;
        await recordFunnel(deps, day, step.kind, report, state);
      }
    }
    result.report[step.kind] = report;
    const short = MEMBER_IDS.filter((m) => (capacity.memberUsed[m] ?? 0) < perBucket).map((m) => `${m} ${capacity.memberUsed[m] ?? 0}/${perBucket}`);
    if (short.length) result.warnings.push(`${step.kind}: ${report.considered} listings, ${report.rejected} rejected, ${report.uncertain} uncertain; window ${report.window}/${LAST_WINDOW} open; below target for ${short.join(", ")}`);
  }
  return result;
}
