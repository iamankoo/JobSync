import { fixedTemplateFor, type FixedEmailTemplate, type TemplateCategory } from "@/config/fixed-email-templates";
import { MEMBERS, type MemberId } from "@/config/members";
import { resumeKindFor } from "@/config/resume-map";
import { FIXED_PROJECT_PROFILES, usesProjectMatchingV2 } from "@/config/project-matching-v2";
import { splitKeywords } from "@/lib/projects/keywords";
import { matchProjects, type MatchStatus } from "@/lib/projects/matching";
import { selectProjectsV2 } from "@/lib/projects/matching-v2";
import type { Project } from "@/lib/projects/types";
import { cleanTitle, mentions, recipientFirstName } from "./email-composer";

/**
 * Drafts from the six APPROVED fixed templates (config/fixed-email-templates.ts). Pure: no I/O, no clock, no model.
 *
 *  - The template is the member's own, picked by the target role: an AI/ML role (the same test that picks the AI/ML resume) gets the
 *    member's AI/ML template, every other role the SDE template.
 *  - Nothing in the approved wording changes. Only the recipient, the company, the role and one company-specific detail are filled in.
 *  - ONLY the project section can change, and only when the Connection has Project Keywords that match the member's OWN Project Library
 *    (lib/projects/matching.ts). The matched project is shown as "<saved name>: <saved Description>" - the Description EXACTLY as saved (no
 *    rewriting, no tech stack, no detailed context appended). If only ONE library project matches, the template's own supporting project
 *    (its second approved project) stays next to it; if two match, both library projects are used. Nothing is invented.
 *  - No keyword, no match, an empty library, or a matched project with no saved Description = the fixed template exactly as approved.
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
  /** What the role works on. */
  roleFocus?: string | null;
  /** Extra role text (a slice of the job description): only used to rank, never to qualify, a project in the purpose matcher. */
  roleText?: string;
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

/** AI/ML or SDE for a role. Pass the member: Anni uses the explicit-software-role rule (config/resume-map.ts), everyone else the original one. */
export const categoryForRole = (jobTitle?: string | null, memberId?: MemberId): TemplateCategory => (resumeKindFor(memberId, jobTitle ?? "") === "AIML" ? "AIML" : "SDE");

const squash = (s: string) => s.replace(/\s+/g, " ").trim();
const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
/** Same project: the saved name and an approved label ("Load GO" vs "Load GO — C++ API Gateway ...") start the same way. */
const sameProject = (label: string, name: string) => {
  const a = norm(label);
  const b = norm(name);
  return Boolean(a && b) && (a.startsWith(b) || b.startsWith(a));
};

/**
 * One saved project as email text: "<saved name>: <saved Description>". The Description is used EXACTLY as the member saved it (only line breaks
 * become spaces so it stays one paragraph): never rewritten, shortened, extended, and the TechStack and the detailed Context are never added.
 * Returns null when the project has no saved Description (nothing may be made up).
 */
export function renderProject(project: Project): string | null {
  const description = project.description.replace(/\s*[\r\n]+\s*/g, " ").trim();
  const name = squash(project.name);
  return name && description ? `${name}: ${description}` : null;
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

type Chosen = { blocks: string[]; source: ProjectSource; names: string[]; status: MatchStatus; why?: string };

/** The purpose matcher (config/project-matching-v2.ts): the member's saved projects compete with the approved projects; only a clear winner replaces one. */
function chooseProjectsV2(input: FixedEmailInput, tpl: FixedEmailTemplate, keyword: string, own: readonly Project[], fixed: Omit<Chosen, "status">): Chosen {
  const profiles = FIXED_PROJECT_PROFILES[input.memberId] ?? [];
  const sel = selectProjectsV2({
    roleKind: tpl.category === "AIML" ? "AIML" : "SDE",
    keywords: splitKeywords(keyword),
    roleText: [input.jobTitle, input.roleFocus, input.roleText].filter(Boolean).join(" "),
    library: own,
    fixed: tpl.projects.map((p) => {
      const prof = profiles.find((x) => p.label.toLowerCase().startsWith(x.label.toLowerCase()));
      return { label: p.label, keywords: prof?.keywords ?? [], category: prof?.category ?? (tpl.category === "AIML" ? "AI/ML" : "SDE") };
    }),
  });
  if (!sel.replaced) return { ...fixed, status: "no-match", why: sel.rejected.length ? `no saved project is a clear purpose match (${sel.rejected[0].name}: ${sel.rejected[0].reason})` : "no saved project is a clear purpose match" };
  const blocks: string[] = [];
  const names: string[] = [];
  for (let i = 0; i < sel.slots.length; i++) {
    const slot = sel.slots[i];
    if (slot.kind === "fixed") {
      blocks.push(`${tpl.projects[i].label}: ${tpl.projects[i].text}`);
      names.push(tpl.projects[i].label);
    } else {
      const text = renderProject(slot.project);
      if (!text) return { ...fixed, status: "no-match", why: `the matched project "${slot.project.name}" has no saved Description` };
      blocks.push(text);
      names.push(squash(slot.project.name));
    }
  }
  return { blocks, source: "library", names, status: sel.slots.every((s) => s.kind === "library") ? "matched" : "primary-only" };
}

function chooseProjects(input: FixedEmailInput, tpl: FixedEmailTemplate): Chosen {
  const fixed = { blocks: tpl.projects.map((p) => `${p.label}: ${p.text}`), source: "fixed" as const, names: tpl.projects.map((p) => p.label) };
  const keyword = (input.projectKeyword ?? "").trim();
  if (!keyword) return { ...fixed, status: "no-keyword" };
  const own = input.library ?? [];
  if (!own.length) return { ...fixed, status: "no-projects", why: "the member has no saved projects" };
  if (usesProjectMatchingV2(input.memberId)) return chooseProjectsV2(input, tpl, keyword, own, fixed);
  const match = matchProjects(keyword, own);
  if (!match.primary) return { ...fixed, status: match.status, why: "no saved project matches the keyword" };
  const primary = renderProject(match.primary.project);
  // The best project has no saved Description to use: nothing may be made up, so the approved projects stay.
  if (!primary) return { ...fixed, status: match.status, why: `the matched project "${match.primary.project.name}" has no saved Description` };
  const second = match.supporting ? renderProject(match.supporting.project) : null;
  if (match.supporting && second) {
    // Two suitable library projects: both are used (the existing selection).
    return { blocks: [primary, second], source: "library", names: [squash(match.primary.project.name), squash(match.supporting.project.name)], status: "matched" };
  }
  // ONE suitable library project: the template's own supporting project (its second approved project) stays; never another one invented.
  const name = squash(match.primary.project.name);
  const keep = [...tpl.projects.slice(1), ...tpl.projects.slice(0, 1)].find((p) => !sameProject(p.label, name)) ?? tpl.projects[1];
  return { blocks: [primary, `${keep.label}: ${keep.text}`], source: "library", names: [name, keep.label], status: "primary-only" };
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
  const category = categoryForRole(input.jobTitle, input.memberId);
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
