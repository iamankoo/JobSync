import { KEYWORD_ALIAS_GROUPS } from "@/config/project-keyword-aliases";
import { normalizeKeyword, splitKeywords } from "./keywords";
import type { Project } from "./types";

/**
 * Deterministic project matching: which of a member's OWN saved projects fit a connection's Project Keywords.
 *
 * Pure (no I/O, no clock, no randomness, no model): the same inputs always give the same answer, so it is fully unit-tested. It only ever
 * SELECTS from the projects the member saved; it never writes, rewrites or invents any project text, skill or number.
 *
 * Keyword level (a connection keyword against a project's saved keywords), strongest first:
 *   exact     same keyword after normalisation ("Full-stack" = "full stack", any case)            100
 *   synonym   same alias group ("RAG" = "retrieval augmented generation"; config/project-keyword-aliases.ts)   85
 *   partial   one keyword contains the other as whole words ("RAG" in "RAG chatbot")             70
 *   related   alias groups that are related but not the same ("Voice AI" ~ "speech")             55
 *
 * Selection:
 *   1. PRIMARY: the project with the highest total (sum, over the connection's keywords, of its best keyword match, plus a small
 *      supporting bonus when the keyword also appears in its tech stack / name / description / context). A project needs at least one
 *      keyword-level match of PRIMARY_MIN_SCORE; the supporting text signals alone never qualify a project. None qualifies = no match.
 *   2. SUPPORTING: from the OTHER projects, the best one that is either matched by a connection keyword itself or shares a keyword
 *      (at least "related" strength) with the primary project, so it complements it. Same category as the primary adds a little. If none
 *      is suitable, only the primary is returned (an unrelated project is never forced in).
 * The same project is never both. Ties are broken by higher best match, more matched keywords, older project, then id: fully deterministic.
 */

export type LinkKind = "exact" | "synonym" | "partial" | "related";
export const LINK_SCORE: Record<LinkKind, number> = { exact: 100, synonym: 85, partial: 70, related: 55 };
/** A project needs at least one keyword-level match this strong to be the primary (or a supporting project matched by a connection keyword). */
export const PRIMARY_MIN_SCORE = LINK_SCORE.related;
/** A supporting project needs a keyword link of at least this strength, to the connection or to the primary project. */
export const SUPPORTING_MIN_SCORE = LINK_SCORE.related;
const MAX_TEXT_BONUS_PER_KEYWORD = 12;
const MAX_TEXT_BONUS = 20;
const SAME_CATEGORY_BONUS = 10;

export interface KeywordLink {
  /** The keyword as the member typed it on the connection (or, for a supporting project's link to the primary, the primary project's keyword). */
  from: string;
  /** The saved keyword of THIS project that matched. */
  to: string;
  kind: LinkKind;
  score: number;
}

export type TextField = "name" | "description" | "techStack" | "context";
export interface TextSignal {
  keyword: string;
  field: TextField;
}

export interface MatchedProject {
  project: Project;
  role: "primary" | "supporting";
  /** Relevance used for ranking (keyword matches plus supporting text signals). */
  score: number;
  /** Connection keyword -> this project's saved keyword. */
  links: KeywordLink[];
  /** Supporting project only: the primary project's keyword -> this project's keyword that made it complementary. */
  primaryLinks: KeywordLink[];
  /** Where a connection keyword also appears in the project's own text (supporting relevance signals only). */
  textSignals: TextSignal[];
}

export type MatchStatus = "matched" | "primary-only" | "no-match" | "no-keyword" | "no-projects";

export interface ProjectMatchResult {
  status: MatchStatus;
  /** The connection's keywords, as typed (split on commas), after removing repeats. */
  keywords: string[];
  primary: MatchedProject | null;
  supporting: MatchedProject | null;
}

// ---- alias tables (built once) ---------------------------------------------------------------------------------------

const TERM_GROUP = new Map<string, string>();
const GROUP_TERMS = new Map<string, string[]>();
const RELATED = new Map<string, Set<string>>();
/** Short terms that may be recognised inside a longer keyword ("RAG chatbot"); other terms under 4 letters only match as the whole keyword. */
const SHORT_OK = new Set(["rag", "llm", "llms", "nlp", "asr", "tts", "stt", "etl", "sql", "api", "apis", "aws", "ios", "mern", "sde", "swe", "genai"]);

for (const g of KEYWORD_ALIAS_GROUPS) {
  const terms = g.terms.map(normalizeKeyword);
  GROUP_TERMS.set(g.id, terms);
  for (const t of terms) if (!TERM_GROUP.has(t)) TERM_GROUP.set(t, g.id);
  if (!RELATED.has(g.id)) RELATED.set(g.id, new Set());
}
for (const g of KEYWORD_ALIAS_GROUPS) {
  for (const r of g.related ?? []) {
    RELATED.get(g.id)?.add(r);
    RELATED.get(r)?.add(g.id);
  }
}

/** Whole-word containment: `phrase` occurs in `text` bounded by spaces (both already normalised). */
const hasPhrase = (text: string, phrase: string) => phrase.length > 0 && ` ${text} `.includes(` ${phrase} `);

/** The alias groups a normalised keyword belongs to: its own term, or terms found inside it as whole words. */
function groupsOf(norm: string): Set<string> {
  const found = new Set<string>();
  const own = TERM_GROUP.get(norm) ?? (norm.length > 3 && norm.endsWith("s") ? TERM_GROUP.get(norm.slice(0, -1)) : undefined);
  if (own) found.add(own);
  for (const [term, group] of TERM_GROUP) {
    if (term === norm) continue;
    if ((term.length >= 4 || SHORT_OK.has(term)) && hasPhrase(norm, term)) found.add(group);
  }
  return found;
}

interface Kw {
  text: string;
  norm: string;
  groups: Set<string>;
}
const parse = (text: string): Kw => {
  const norm = normalizeKeyword(text);
  return { text, norm, groups: groupsOf(norm) };
};

/** How strongly two keywords match, or null when they do not. */
function pair(a: Kw, b: Kw): { kind: LinkKind; score: number } | null {
  if (!a.norm || !b.norm) return null;
  if (a.norm === b.norm) return { kind: "exact", score: LINK_SCORE.exact };
  for (const g of a.groups) if (b.groups.has(g)) return { kind: "synonym", score: LINK_SCORE.synonym };
  const [short, long] = a.norm.length <= b.norm.length ? [a.norm, b.norm] : [b.norm, a.norm];
  if (short.length >= 3 && hasPhrase(long, short)) return { kind: "partial", score: LINK_SCORE.partial };
  for (const ga of a.groups) for (const gb of b.groups) if (RELATED.get(ga)?.has(gb)) return { kind: "related", score: LINK_SCORE.related };
  return null;
}

// ---- scoring -----------------------------------------------------------------------------------------------------------

interface Evaluation {
  project: Project;
  links: KeywordLink[];
  /** Sum of the best keyword match for each connection keyword. */
  keywordScore: number;
  best: number;
  textBonus: number;
  textSignals: TextSignal[];
  total: number;
  saved: Kw[];
}

/** Words that name a connection keyword in free text: the keyword itself and the other terms of its alias group. */
function phrasesFor(k: Kw): string[] {
  const out = new Set<string>([k.norm]);
  for (const g of k.groups) if (TERM_GROUP.get(k.norm) === g) for (const t of GROUP_TERMS.get(g) ?? []) out.add(t);
  return [...out].filter((p) => p.length >= 3 || SHORT_OK.has(p));
}

const TEXT_WEIGHT: Record<TextField, number> = { techStack: 8, name: 4, description: 4, context: 4 };

function evaluate(connection: Kw[], project: Project): Evaluation {
  const saved = project.keywords.map(parse);
  const links: KeywordLink[] = [];
  for (const ck of connection) {
    let best: KeywordLink | null = null;
    for (const pk of saved) {
      const m = pair(ck, pk);
      if (m && (!best || m.score > best.score)) best = { from: ck.text, to: pk.text, kind: m.kind, score: m.score };
    }
    if (best) links.push(best);
  }
  const keywordScore = links.reduce((n, l) => n + l.score, 0);
  const texts: Record<TextField, string> = {
    name: normalizeKeyword(project.name),
    description: normalizeKeyword(project.description),
    techStack: normalizeKeyword(project.techStack),
    context: normalizeKeyword(project.context),
  };
  const textSignals: TextSignal[] = [];
  let textBonus = 0;
  for (const ck of connection) {
    let forKeyword = 0;
    for (const phrase of phrasesFor(ck)) {
      for (const field of Object.keys(TEXT_WEIGHT) as TextField[]) {
        if (forKeyword >= MAX_TEXT_BONUS_PER_KEYWORD) break;
        if (hasPhrase(texts[field], phrase) && !textSignals.some((s) => s.keyword === ck.text && s.field === field)) {
          textSignals.push({ keyword: ck.text, field });
          forKeyword = Math.min(MAX_TEXT_BONUS_PER_KEYWORD, forKeyword + TEXT_WEIGHT[field]);
        }
      }
    }
    textBonus += forKeyword;
  }
  textBonus = Math.min(MAX_TEXT_BONUS, textBonus);
  return { project, links, keywordScore, best: links.reduce((n, l) => Math.max(n, l.score), 0), textBonus, textSignals, total: keywordScore + textBonus, saved };
}

/** Deterministic order: higher total, higher best match, more matched keywords, older project, then id. */
function byRank(a: { total: number; best: number; links: unknown[]; project: Project }, b: typeof a): number {
  return b.total - a.total || b.best - a.best || b.links.length - a.links.length || a.project.createdAt.localeCompare(b.project.createdAt) || a.project.projectId.localeCompare(b.project.projectId);
}

/**
 * Picks the primary and the supporting project for a connection's Project Keywords from `projects`, which MUST be the current member's own
 * library (the caller reads it with the session/owner member id; see lib/projects/select.ts). A blank keyword, an empty library or no
 * suitable project returns no selection; it never throws and never falls back to an unrelated project.
 */
export function matchProjects(connectionKeyword: string | undefined | null, projects: readonly Project[]): ProjectMatchResult {
  const keywords = splitKeywords(connectionKeyword);
  const none = (status: MatchStatus): ProjectMatchResult => ({ status, keywords, primary: null, supporting: null });
  if (!keywords.length) return none("no-keyword");
  if (!projects.length) return none("no-projects");
  const connection = keywords.map(parse).filter((k) => k.norm);
  if (!connection.length) return none("no-keyword");

  const evals = projects.map((p) => evaluate(connection, p));
  const primaryEval = evals.filter((e) => e.best >= PRIMARY_MIN_SCORE).sort(byRank)[0];
  if (!primaryEval) return none("no-match");
  const primary: MatchedProject = { project: primaryEval.project, role: "primary", score: primaryEval.total, links: primaryEval.links, primaryLinks: [], textSignals: primaryEval.textSignals };

  // Supporting: another project that a connection keyword matches, or that shares a keyword with the primary project.
  const candidates = evals
    .filter((e) => e.project.projectId !== primaryEval.project.projectId)
    .map((e) => {
      const primaryLinks: KeywordLink[] = [];
      for (const pk of primaryEval.saved) {
        let best: KeywordLink | null = null;
        for (const ck of e.saved) {
          const m = pair(pk, ck);
          if (m && (!best || m.score > best.score)) best = { from: pk.text, to: ck.text, kind: m.kind, score: m.score };
        }
        if (best) primaryLinks.push(best);
      }
      const affinity = primaryLinks.reduce((n, l) => Math.max(n, l.score), 0);
      const suitable = e.best >= SUPPORTING_MIN_SCORE || affinity >= SUPPORTING_MIN_SCORE;
      const total = e.keywordScore + Math.round(affinity / 2) + (e.project.category === primaryEval.project.category ? SAME_CATEGORY_BONUS : 0) + Math.round(e.textBonus / 2);
      return { ...e, primaryLinks, suitable, total };
    })
    .filter((e) => e.suitable)
    .sort(byRank);
  const s = candidates[0];
  const supporting: MatchedProject | null = s ? { project: s.project, role: "supporting", score: s.total, links: s.links, primaryLinks: s.primaryLinks, textSignals: s.textSignals } : null;
  return { status: supporting ? "matched" : "primary-only", keywords, primary, supporting };
}
