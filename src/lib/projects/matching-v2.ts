import { LIBRARY_MIN_EVIDENCE, PURPOSE_DOMAINS, REPLACE_MARGIN, type PurposeDomain } from "@/config/project-matching-v2";
import { normalizeKeyword } from "./keywords";
import type { Project } from "./types";

/**
 * Purpose-based deterministic project selection (see config/project-matching-v2.ts). Pure: no I/O, no clock, no randomness, no model.
 *
 *  1. Eligibility: an AI/ML role only considers AI/ML projects and an SDE role only SDE projects (the Category the member saved), so a shared
 *     technology can never pull an AI/ML project into a backend role or the reverse.
 *  2. Evidence: each Connection keyword is mapped to PURPOSE domains (voice, agentic, retrieval, computer vision, systems, ...). A candidate scores
 *     only through the purposes its own keywords demonstrate: the very same keyword 100, a synonym of it 85, the same purpose through a different
 *     concept 70. Broad purposes (machine learning, LLM) and domain context (healthcare) count less and never qualify a project; technology words
 *     (backend, Python, PostgreSQL, FastAPI, Docker, ...) count nothing at all, they only add a small bonus once real evidence exists.
 *  3. Competition: the approved fixed projects are candidates too (scored from their profiles). A library project needs real evidence (a core
 *     keyword matched at >= LIBRARY_MIN_EVIDENCE). The best two projects are chosen greedily by how much of the keywords' meaning each ADDS to what
 *     is already covered; the approved projects get a head start of REPLACE_MARGIN, so a library project has to clearly beat them and ties keep the
 *     approved text. A winner takes the place of the approved project that was dropped (one winner replaces ONE, the other approved project
 *     stays; two winners replace both). With no winner the approved template is returned untouched.
 */

export type RoleKind = "AIML" | "SDE";
export type SlotSource = { kind: "fixed"; label: string; score: number } | { kind: "library"; project: Project; score: number; evidence: number };

export interface FixedSlotInput {
  label: string;
  /** Used only to score the fixed project; set from FIXED_PROJECT_PROFILES. */
  keywords: readonly string[];
  category: "AI/ML" | "SDE";
}

export interface SelectInput {
  roleKind: RoleKind;
  keywords: readonly string[];
  /** Title, focus and a slice of the job description (ranking bonus only; never qualifies a project). */
  roleText?: string;
  library: readonly Project[];
  fixed: readonly FixedSlotInput[];
}

export interface SelectResult {
  /** One entry per template slot, in the approved order. */
  slots: SlotSource[];
  /** Library projects that were considered but did not win, with the reason (for notes and tests). */
  rejected: { name: string; reason: string }[];
  /** True when at least one library project replaced a fixed project. */
  replaced: boolean;
}

const SHORT_TERMS = new Set(["rag", "llm", "llms", "mcp", "asr", "tts", "stt", "nlp", "ocr", "cpp", "api", "apis", "sql", "aws", "gcp", "rpa", "genai", "ai"]);
const hasPhrase = (text: string, phrase: string) => ` ${text} `.includes(` ${phrase} `);

export interface TermHit {
  domain: PurposeDomain;
  /** The synonym cluster inside the domain. */
  cluster: string;
  /** 100 exact term, 85 embedded multi-word term, 70 embedded single word. */
  strength: number;
}

const TERM_INDEX: { term: string; domain: PurposeDomain; cluster: string }[] = PURPOSE_DOMAINS.flatMap((d) => d.clusters.flatMap((c, i) => c.map((t) => ({ term: normalizeKeyword(t), domain: d, cluster: `${d.id}:${i}` }))));

/** The purpose clusters a phrase belongs to (a term equal to it, or a term found inside it as whole words), strongest hit per cluster. */
export function domainsOf(phrase: string): TermHit[] {
  const p = normalizeKeyword(phrase);
  const best = new Map<string, TermHit>();
  for (const { term, domain, cluster } of TERM_INDEX) {
    let strength = 0;
    if (p === term) strength = 100;
    else if (hasPhrase(p, term) && (term.length >= 4 || SHORT_TERMS.has(term))) strength = term.includes(" ") ? 85 : 70;
    if (strength && (best.get(cluster)?.strength ?? 0) < strength) best.set(cluster, { domain, cluster, strength });
  }
  return [...best.values()];
}

const isCore = (d: PurposeDomain) => !d.techOnly && !d.broad && !d.secondary;
const weightOf = (d: PurposeDomain) => (d.techOnly ? 0 : d.broad ? 0.5 : d.secondary ? 0.6 : 1);

interface Entry {
  nk: string;
  hits: TermHit[];
}
export interface Profile {
  entries: Entry[];
  techDomains: Set<string>;
}

export function profileOf(keywords: readonly string[]): Profile {
  const entries: Entry[] = keywords.map((k) => ({ nk: normalizeKeyword(k), hits: domainsOf(k) }));
  const techDomains = new Set<string>();
  for (const e of entries) for (const h of e.hits) if (h.domain.techOnly) techDomains.add(h.domain.id);
  return { entries, techDomains };
}

export interface Scored {
  /** What this candidate contributes for each connection keyword (same order as the keywords). */
  contrib: number[];
  /** The strongest CORE contribution (a library project needs >= LIBRARY_MIN_EVIDENCE). */
  evidence: number;
  /** Small bonus (technology overlap, role domain), only once real evidence exists. */
  bonus: number;
  matched: { keyword: string; domain: string; strength: number }[];
}

export function scoreCandidate(keywords: readonly string[], roleText: string, cand: Profile): Scored {
  const contrib: number[] = [];
  const matched: Scored["matched"] = [];
  let evidence = 0;
  let techOverlap = 0;
  for (const k of keywords) {
    const nk = normalizeKeyword(k);
    const hits = domainsOf(k);
    const purposeHits = hits.filter((h) => !h.domain.techOnly);
    for (const h of hits) if (h.domain.techOnly && cand.techDomains.has(h.domain.id)) techOverlap += 1;
    let best = 0;
    let bestDomain = "";
    let bestCore = 0;
    const techOnlyKeyword = hits.length > 0 && purposeHits.length === 0;
    // the very same keyword (never a technology word)
    if (!techOnlyKeyword && cand.entries.some((e) => e.nk === nk)) {
      const w = purposeHits.length ? Math.max(...purposeHits.map((h) => weightOf(h.domain))) : 1;
      best = 100 * w;
      bestDomain = purposeHits[0]?.domain.id ?? "keyword";
      if (w === 1) bestCore = 100;
    }
    for (const h of purposeHits) {
      for (const e of cand.entries) {
        for (const ch of e.hits) {
          if (ch.domain.id !== h.domain.id) continue;
          const sameCluster = ch.cluster === h.cluster;
          // different industries are unrelated: for domain context only the very same concept counts
          const base = sameCluster && h.strength >= 85 && ch.strength >= 85 ? 85 : !sameCluster && h.domain.secondary ? 0 : 70;
          if (!base) continue;
          const v = base * weightOf(h.domain);
          if (v > best) {
            best = v;
            bestDomain = h.domain.id;
          }
          if (isCore(h.domain) && base > bestCore) bestCore = base;
        }
      }
    }
    contrib.push(best);
    if (best > 0) matched.push({ keyword: k, domain: bestDomain, strength: best });
    evidence = Math.max(evidence, bestCore);
  }
  let bonus = 0;
  if (evidence >= LIBRARY_MIN_EVIDENCE) {
    bonus += Math.min(10, techOverlap * 4);
    for (const h of domainsOf(roleText)) if (isCore(h.domain) && cand.entries.some((e) => e.hits.some((x) => x.domain.id === h.domain.id))) bonus += 8;
    bonus = Math.min(bonus, 18);
  }
  return { contrib, evidence, bonus, matched };
}

const categoryFor = (kind: RoleKind) => (kind === "AIML" ? "AI/ML" : "SDE");
const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
const sameName = (a: string, b: string) => {
  const x = norm(a);
  const y = norm(b);
  return Boolean(x && y) && (x.startsWith(y) || y.startsWith(x));
};

interface Cand {
  fixedIndex: number; // -1 for a library project
  project?: Project;
  label: string;
  scored: Scored;
}

export function selectProjectsV2(input: SelectInput): SelectResult {
  const roleText = input.roleText ?? "";
  const rejected: SelectResult["rejected"] = [];
  const want = categoryFor(input.roleKind);
  const slots: SlotSource[] = input.fixed.map((f) => ({ kind: "fixed", label: f.label, score: 0 }));
  const unchanged = (): SelectResult => ({ slots, rejected, replaced: false });
  if (!input.keywords.length) return unchanged();

  const cands: Cand[] = input.fixed.map((f, i) => ({ fixedIndex: i, label: f.label, scored: scoreCandidate(input.keywords, roleText, profileOf(f.keywords)) }));
  const seen = new Set<string>();
  const ordered = [...input.library].sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.projectId.localeCompare(b.projectId));
  for (const p of ordered) {
    if (p.category !== want) { rejected.push({ name: p.name, reason: `category ${p.category} is not eligible for a ${want} role` }); continue; }
    if (!p.description.trim()) { rejected.push({ name: p.name, reason: "no saved Description" }); continue; }
    if (input.fixed.some((f) => sameName(f.label, p.name))) { rejected.push({ name: p.name, reason: "same project as an approved template project" }); continue; }
    const key = norm(p.name);
    if (seen.has(key)) { rejected.push({ name: p.name, reason: "duplicate project name" }); continue; }
    seen.add(key);
    const scored = scoreCandidate(input.keywords, roleText, profileOf(p.keywords));
    if (scored.evidence < LIBRARY_MIN_EVIDENCE) { rejected.push({ name: p.name, reason: scored.matched.length ? "only generic or supporting overlap (no purpose evidence)" : "no purpose evidence" }); continue; }
    cands.push({ fixedIndex: -1, project: p, label: p.name, scored });
  }

  // Greedy choice of the best N projects by marginal coverage of the keywords' meaning; approved projects start REPLACE_MARGIN ahead.
  const n = input.fixed.length;
  const covered = input.keywords.map(() => 0);
  const chosen: Cand[] = [];
  const remaining = [...cands];
  while (chosen.length < n && remaining.length) {
    let bestIdx = -1;
    let bestVal = -Infinity;
    remaining.forEach((c, i) => {
      const gain = c.scored.contrib.reduce((a, v, k) => a + Math.max(0, v - covered[k]), 0) + c.scored.bonus + (c.fixedIndex >= 0 ? REPLACE_MARGIN : 0);
      const better =
        gain > bestVal ||
        (gain === bestVal &&
          // ties keep the approved project, then the LATER template slot (so the first slot is the one replaced), then the older saved project
          (c.fixedIndex >= 0 && remaining[bestIdx].fixedIndex < 0
            ? true
            : c.fixedIndex < 0 && remaining[bestIdx].fixedIndex >= 0
              ? false
              : c.fixedIndex >= 0
                ? c.fixedIndex > remaining[bestIdx].fixedIndex
                : (c.project!.createdAt + c.project!.projectId) < (remaining[bestIdx].project!.createdAt + remaining[bestIdx].project!.projectId)));
      if (better) {
        bestVal = gain;
        bestIdx = i;
      }
    });
    const [pick] = remaining.splice(bestIdx, 1);
    chosen.push(pick);
    pick.scored.contrib.forEach((v, k) => (covered[k] = Math.max(covered[k], v)));
  }

  const libs = chosen.filter((c) => c.fixedIndex < 0);
  if (!libs.length) {
    for (const c of cands) if (c.fixedIndex < 0) rejected.push({ name: c.label, reason: "does not clearly beat the approved projects" });
    return unchanged();
  }
  const keptFixed = new Set(chosen.filter((c) => c.fixedIndex >= 0).map((c) => c.fixedIndex));
  const freeSlots = slots.map((_, i) => i).filter((i) => !keptFixed.has(i));
  libs.forEach((c, j) => {
    const idx = freeSlots[j];
    slots[idx] = { kind: "library", project: c.project!, score: Math.round(c.scored.evidence + c.scored.bonus), evidence: c.scored.evidence };
  });
  for (const c of cands) if (c.fixedIndex < 0 && !libs.includes(c)) rejected.push({ name: c.label, reason: "does not add more than the projects already chosen" });
  return { slots, rejected, replaced: true };
}
