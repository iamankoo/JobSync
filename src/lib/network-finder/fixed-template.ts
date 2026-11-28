import { fixedTemplateFor, type FixedEmailTemplate, type TemplateCategory } from "@/config/fixed-email-templates";
import { MEMBERS, type MemberId } from "@/config/members";
import { resumeKindForRole } from "@/config/resume-map";
import { matchProjects, type MatchStatus, type MatchedProject } from "@/lib/projects/matching";
import type { Project } from "@/lib/projects/types";
import { cleanTitle, mentions, recipientFirstName } from "./email-composer";

/**
 * Drafts from the six APPROVED fixed templates (config/fixed-email-templates.ts). Pure: no I/O, no clock, no model.
 *
 *  - The template is the member's own, picked by the target role: an AI/ML role (the same test that picks the AI/ML resume) gets the
 *    member's AI/ML template, every other role the SDE template.
 *  - Nothing in the approved wording changes. Only the recipient, the company, the role and one company-specific detail are filled in.
 *  - ONLY the project section can change, and only when the Connection has Project Keywords that match the member's OWN Project Library
 *    (lib/projects/matching.ts). Then the fixed projects are replaced by the matched primary (and optional supporting) project, written
 *    ONLY from what the member saved (description, relevant sentences of the detailed context, tech stack). Nothing is invented.
 *  - No keyword, no match, an empty library, or a matched project with no saved details = the fixed template exactly as approved.
 */

export type ProjectSource = "fixed" | "library";

export interface FixedEmailInput {
  memberId: MemberId;
  company: string;
  /** One sentence of VERIFIED company text (from discovery / the company's own pages), when known. */
  companyContext?: string;
  recipientName?: string;
  /** The job title the draft is for (e.g. the Role to Apply). Decides AI/ML vs SDE and appears in the subject. */
  jobTitle?: string | null;
  internship?: boolean;
  /** What the role works on (used only to pick relevant saved project sentences). */
  roleFocus?: string | null;
  /** The Connection's Project Keywords (free text). */
  projectKeyword?: string;
  /** The member's OWN saved projects; null/undefined = none (a missing MemberProjects tab counts as none). */
  library?: readonly Project[] | null;
}

export interface FixedEmail {
  subject: string;
  body: string;
  category: TemplateCategory;
  templateId: string;
  projectSource: ProjectSource;
  /** Names of the projects the email presents (fixed or library). */
  projects: string[];
  matchStatus: MatchStatus;
  /** Why the fixed projects were kept although a keyword was present (undefined otherwise). */
  keptFixedBecause?: string;
}

export const categoryForRole = (jobTitle?: string | null): TemplateCategory => (resumeKindForRole(jobTitle ?? "") === "AIML" ? "AIML" : "SDE");

const squash = (s: string) => s.replace(/\s+/g, " ").trim();
const splitSentences = (text: string): string[] => (squash(text).match(/[^.!?]+(?:[.!?]+(?=\s|$)|$)/g) ?? []).map((x) => x.trim()).filter(Boolean);
const endSentence = (s: string) => (/[.!?]$/.test(s) ? s : `${s}.`);
const words = (s: string) => (s.match(/[A-Za-z0-9][A-Za-z0-9'’.+#/-]*/g) ?? []).length;
const contentWords = (s: string) => new Set((s.toLowerCase().match(/[a-z]{4,}/g) ?? []).filter((w) => !STOP.has(w)));
const STOP = new Set(["with", "that", "this", "your", "from", "have", "their", "they", "into", "what", "will", "them", "been", "more", "also", "such", "than", "help", "make", "build", "built", "using", "used", "team", "work", "company", "platform", "product", "products", "project", "system"]);

/** The most words one rewritten project may use (the approved projects are 25-60 words). */
export const MAX_PROJECT_WORDS = 75;
const MAX_CONTEXT_SENTENCE = 260;

/**
 * One saved project as email text ("Name: ..."), from the member's own saved fields only: the short description, one detailed-context
 * sentence that overlaps the company / role / keyword (or the first one when there is no description), then the tech stack. Whole
 * sentences only (never cut mid-sentence). Returns null when the project has no saved details beyond its name.
 */
export function renderProject(project: Project, relevance: string): string | null {
  const parts: string[] = [];
  const desc = squash(project.description);
  const ctx = splitSentences(project.context).filter((s) => s.length <= MAX_CONTEXT_SENTENCE);
  if (desc) parts.push(endSentence(desc));
  const want = contentWords(relevance);
  const same = (a: string, b: string) => a.toLowerCase().replace(/[^a-z0-9]/g, "") === b.toLowerCase().replace(/[^a-z0-9]/g, "");
  const overlap = ctx.find((s) => !parts.some((p) => same(p, s)) && [...contentWords(s)].some((w) => want.has(w)));
  const lead = !desc ? ctx[0] : undefined;
  for (const s of [lead, overlap]) if (s && !parts.some((p) => same(p, s))) parts.push(endSentence(s));
  const stack = squash(project.techStack).replace(/[.;,]+$/, "");
  if (stack) parts.push(`Built with ${stack}.`);
  if (!parts.length) return null;
  const kept: string[] = [];
  for (const part of parts) {
    if (kept.length && words(`${project.name}: ${[...kept, part].join(" ")}`) > MAX_PROJECT_WORDS) break;
    kept.push(part);
  }
  return `${squash(project.name)}: ${kept.join(" ")}`;
}

/** A noun phrase for "...interested in {detail}", from VERIFIED company text only; otherwise a neutral, claim-free phrase. */
export function companyDetail(company: string, companyContext?: string): string {
  const ctx = (companyContext ?? "").replace(/["“”]/g, "").replace(/\s+/g, " ").replace(/[.!?]+$/, "").trim();
  if (!ctx) return "the work your team is doing";
  const m = /^(.{2,60}?)\s+(is|are|provides|builds|offers|helps|develops|creates|makes|delivers)\s+(.+)$/i.exec(ctx);
  // The sentence must be ABOUT this company (its subject shares a word with the company name), e.g. "Magic Hour is ..." for "Magic Hour AI".
  const nameWords = new Set(company.toLowerCase().match(/[a-z0-9]{3,}/g) ?? []);
  if (m && (m[1].toLowerCase().match(/[a-z0-9]{3,}/g) ?? []).some((w) => nameWords.has(w))) return /^(is|are)$/i.test(m[2]) ? `its work as ${m[3]}` : `the way ${m[1]} ${m[2].toLowerCase()} ${m[3]}`;
  return `its work (${ctx})`;
}

const subjectRoleFor = (tpl: FixedEmailTemplate, input: FixedEmailInput): string => {
  if (!input.jobTitle?.trim()) return tpl.defaultRole;
  let role = cleanTitle(input.jobTitle);
  if (input.internship) role = /\bintern\b$/i.test(role) ? role.replace(/\bintern$/i, "Internship") : /\binternship\b/i.test(role) ? role : `${role} Internship`;
  return role;
};

function chooseProjects(input: FixedEmailInput, tpl: FixedEmailTemplate): { blocks: string[]; source: ProjectSource; names: string[]; status: MatchStatus; why?: string } {
  const fixed = { blocks: tpl.projects.map((p) => `${p.label}: ${p.text}`), source: "fixed" as const, names: tpl.projects.map((p) => p.label) };
  const keyword = (input.projectKeyword ?? "").trim();
  if (!keyword) return { ...fixed, status: "no-keyword" };
  const own = input.library ?? [];
  if (!own.length) return { ...fixed, status: "no-projects", why: "the member has no saved projects" };
  const match = matchProjects(keyword, own);
  if (!match.primary) return { ...fixed, status: match.status, why: "no saved project matches the keyword" };
  const relevance = [input.companyContext, input.jobTitle, input.roleFocus, keyword].filter(Boolean).join(" ");
  const chosen: MatchedProject[] = [match.primary, ...(match.supporting ? [match.supporting] : [])];
  const rendered = chosen.map((c) => ({ c, text: renderProject(c.project, relevance) }));
  // The best project has no saved details to write from: nothing may be made up, so the approved projects stay.
  if (!rendered[0].text) return { ...fixed, status: match.status, why: `the matched project "${rendered[0].c.project.name}" has no saved details` };
  const used = rendered.filter((r): r is { c: MatchedProject; text: string } => Boolean(r.text));
  return { blocks: used.map((r) => r.text), source: "library", names: used.map((r) => squash(r.c.project.name)), status: used.length > 1 ? "matched" : "primary-only" };
}

/** Problems that must stop a fixed-template draft (empty = OK). */
export function validateFixedEmail(body: string, memberId: MemberId, company: string): string[] {
  const problems: string[] = [];
  if (/\{\{|\}\}|\{(company|role|detail)\}|\[[A-Z][A-Za-z0-9 -]*(URL|Name|Company|Position)[A-Za-z0-9 ,/-]*\]/i.test(body)) problems.push("unresolved placeholder");
  if (/…|\.\.\./.test(body)) problems.push("ellipsis / truncation");
  if (!mentions(body, company)) problems.push("company not mentioned");
  for (const other of MEMBERS.filter((o) => o.id !== memberId)) {
    for (const v of [other.fullName, other.linkedinUrl, other.githubUrl]) if (body.includes(v)) problems.push(`another member's identity (${other.id})`);
  }
  return problems;
}

/** The complete draft (subject + body, no extra config signature) for one member, one contact, one connection. */
export function composeFixedEmail(input: FixedEmailInput): FixedEmail {
  const category = categoryForRole(input.jobTitle);
  const tpl = fixedTemplateFor(input.memberId, category);
  const company = input.company.trim();
  const role = subjectRoleFor(tpl, input);
  const vals: Record<string, string> = { company, role, detail: companyDetail(company, input.companyContext) };
  const fill = (s: string) => s.replace(/\{(company|role|detail)\}/g, (_m, k: string) => vals[k]);
  const first = recipientFirstName(input.recipientName);
  const assemble = (blocks: string[]) =>
    [`Hi ${first ?? "Hiring Team"},`, ...tpl.intro.map(fill), tpl.projectLead, ...blocks, ...tpl.outro.map(fill), tpl.signature.join("\n")].join("\n\n");

  const chosen = chooseProjects(input, tpl);
  let body = assemble(chosen.blocks);
  let source = chosen.source;
  let names = chosen.names;
  let status = chosen.status;
  let why = chosen.why;
  // Saved text that breaks the draft rules (e.g. a placeholder-like "[Name]") never ships: the approved projects are used instead.
  if (source === "library" && validateFixedEmail(body, input.memberId, company).length) {
    body = assemble(tpl.projects.map((p) => `${p.label}: ${p.text}`));
    source = "fixed";
    names = tpl.projects.map((p) => p.label);
    status = "no-match";
    why = "the rewritten projects failed the draft checks";
  }
  return { subject: `Application for ${role} at ${company}`, body, category, templateId: `${input.memberId}-${category}-v${tpl.version}`, projectSource: source, projects: names, matchStatus: status, ...(why ? { keptFixedBecause: why } : {}) };
}
