/**
 * Deterministic project matching (src/lib/projects/matching.ts), keyword helpers and the alias table. Pure: no sheet, no Gmail, no model.
 */
import { describe, expect, it } from "vitest";
import { KEYWORD_ALIAS_GROUPS } from "@/config/project-keyword-aliases";
import { normalizeKeyword, splitKeywords } from "@/lib/projects/keywords";
import { LINK_SCORE, matchProjects } from "@/lib/projects/matching";
import type { Project, ProjectCategory } from "@/lib/projects/types";

let n = 0;
const proj = (name: string, category: ProjectCategory, keywords: string[], over: Partial<Project> = {}): Project => {
  n += 1;
  const at = `2026-11-${String(n).padStart(2, "0")}T10:00:00.000Z`;
  return { projectId: `prj_${name.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`, name, description: "", techStack: "", context: "", category, keywords, createdAt: at, updatedAt: at, ...over };
};

const VOICE = proj("Voice Agent Platform", "AI/ML", ["Voice AI", "Agentic AI"], { techStack: "Python, Twilio, FastAPI" });
const DOCS = proj("DocuChat", "AI/ML", ["RAG", "LLM"]);
const PAY = proj("Payments API", "SDE", ["Backend Engineering", "Python"]);
const SITE = proj("Portfolio Site", "SDE", ["Frontend", "React"]);
const REAL = proj("RealPath", "AI/ML", ["RAG", "Full-stack", "Next.js"]);
const LIB = [VOICE, DOCS, PAY, SITE, REAL];

describe("keyword helpers", () => {
  it("splits free text on commas, semicolons, pipes and line breaks, trims and drops case-insensitive repeats", () => {
    expect(splitKeywords("Voice AI, RAG;  Agentic AI | backend engineering\nPython,, rag ")).toEqual(["Voice AI", "RAG", "Agentic AI", "backend engineering", "Python"]);
    expect(splitKeywords("")).toEqual([]);
    expect(splitKeywords(undefined)).toEqual([]);
    expect(splitKeywords(" , ; ")).toEqual([]);
  });
  it("normalises case, hyphens, slashes and symbols; keeps C++ and C# distinct", () => {
    expect(normalizeKeyword("Full-stack")).toBe("full stack");
    expect(normalizeKeyword("  FULL   STACK ")).toBe("full stack");
    expect(normalizeKeyword("AI/ML")).toBe("ai ml");
    expect(normalizeKeyword("Next.js")).toBe("next js");
    expect(normalizeKeyword("C++")).toBe("cpp");
    expect(normalizeKeyword("C#")).toBe("csharp");
    expect(normalizeKeyword("R&D")).toBe("r and d");
  });
});

describe("alias table", () => {
  const norm = KEYWORD_ALIAS_GROUPS.flatMap((g) => g.terms.map((t) => ({ id: g.id, term: normalizeKeyword(t) })));
  it("has unique group ids and no term in two groups", () => {
    expect(new Set(KEYWORD_ALIAS_GROUPS.map((g) => g.id)).size).toBe(KEYWORD_ALIAS_GROUPS.length);
    const seen = new Map<string, string>();
    for (const { id, term } of norm) {
      expect(seen.has(term) ? `${term} is in ${seen.get(term)} and ${id}` : "ok").toBe("ok");
      seen.set(term, id);
    }
  });
  it("only relates to groups that exist, and never to itself", () => {
    const ids = new Set(KEYWORD_ALIAS_GROUPS.map((g) => g.id));
    for (const g of KEYWORD_ALIAS_GROUPS) for (const r of g.related ?? []) {
      expect(ids.has(r), `${g.id} -> ${r}`).toBe(true);
      expect(r).not.toBe(g.id);
    }
  });
});

describe("matching a connection keyword with saved project keywords", () => {
  it("exact match, ignoring case", () => {
    const r = matchProjects("voice ai", LIB);
    expect(r.status).toMatch(/matched|primary-only/);
    expect(r.primary?.project).toBe(VOICE);
    expect(r.primary?.links[0]).toMatchObject({ from: "voice ai", to: "Voice AI", kind: "exact", score: LINK_SCORE.exact });
  });
  it("treats hyphens, spaces and case as the same keyword", () => {
    expect(matchProjects("Full stack", [REAL]).primary?.links[0]).toMatchObject({ to: "Full-stack", kind: "exact" });
    expect(matchProjects("FULL-STACK", [REAL]).primary?.project).toBe(REAL);
  });
  it("matches aliases of the same idea (synonym), below an exact match", () => {
    const r = matchProjects("Retrieval Augmented Generation", LIB);
    expect(r.primary?.links[0]).toMatchObject({ to: "RAG", kind: "synonym", score: LINK_SCORE.synonym });
    expect(r.primary?.project).toBe(DOCS); // DocuChat and RealPath tie; the older project wins
    expect(matchProjects("AI agents", [VOICE]).primary?.links[0]).toMatchObject({ to: "Agentic AI", kind: "synonym" });
    expect(matchProjects("back end", [PAY]).primary?.links[0]).toMatchObject({ to: "Backend Engineering", kind: "synonym" });
  });
  it("matches a keyword that contains or is contained in a saved keyword as whole words (partial)", () => {
    const p = proj("Pay Core", "SDE", ["Payments Infrastructure"]);
    expect(matchProjects("Payments", [p]).primary?.links[0]).toMatchObject({ kind: "partial", score: LINK_SCORE.partial });
    expect(matchProjects("payments infrastructure team", [p]).primary?.links[0]).toMatchObject({ kind: "partial" });
    expect(matchProjects("Pay", [p]).status).toBe("no-match"); // part of a word is not a match
  });
  it("matches related ideas (related), the weakest level", () => {
    const r = matchProjects("Speech Recognition", [VOICE]);
    expect(r.primary?.project).toBe(VOICE);
    expect(r.primary?.links[0]).toMatchObject({ kind: "related", score: LINK_SCORE.related });
  });
  it("prefers exact over synonym over related", () => {
    const exact = proj("A", "AI/ML", ["RAG"]);
    const syn = proj("B", "AI/ML", ["Retrieval Augmented Generation"]);
    const rel = proj("C", "AI/ML", ["LLM"]);
    expect(matchProjects("RAG", [rel, syn, exact]).primary?.project).toBe(exact);
    expect(matchProjects("RAG", [rel, syn]).primary?.project).toBe(syn);
    expect(matchProjects("RAG", [rel]).primary?.project).toBe(rel);
  });
  it("adds up several connection keywords: the project matching more of them wins", () => {
    const r = matchProjects("Voice AI, Agentic AI", LIB);
    expect(r.primary?.project).toBe(VOICE);
    expect(r.primary?.links.map((l) => l.kind)).toEqual(["exact", "exact"]);
  });
  it("is deterministic when projects tie: older project first, whatever the input order", () => {
    const a = matchProjects("RAG", [REAL, DOCS]);
    const b = matchProjects("RAG", [DOCS, REAL]);
    expect(a.primary?.project).toBe(DOCS);
    expect(b.primary?.project).toBe(DOCS);
    expect(matchProjects("RAG", [...LIB].reverse())).toEqual(matchProjects("RAG", LIB));
  });
});

describe("supporting text signals", () => {
  it("never qualify a project on their own (keywords decide)", () => {
    const textOnly = proj("Text Only", "AI/ML", [], { techStack: "RAG pipeline with embeddings", description: "A RAG chatbot", context: "Built RAG" });
    expect(matchProjects("RAG", [textOnly]).status).toBe("no-match");
    expect(matchProjects("RAG", [proj("Other", "AI/ML", ["Blockchain"], { techStack: "RAG" })]).status).toBe("no-match");
  });
  it("break a tie between two equally keyword-matched projects", () => {
    const older = proj("Older", "AI/ML", ["RAG"]);
    const newer = proj("Newer", "AI/ML", ["RAG"], { techStack: "Python, RAG, Chroma" });
    const r = matchProjects("RAG", [older, newer]);
    expect(r.primary?.project).toBe(newer);
    expect(r.primary?.textSignals).toEqual([{ keyword: "RAG", field: "techStack" }]);
    expect(r.primary?.score).toBe(LINK_SCORE.exact + 8);
  });
  it("are capped so they cannot outweigh a stronger keyword match", () => {
    const stuffed = proj("Stuffed", "AI/ML", ["LLM"], { name: "RAG", description: "RAG", techStack: "RAG", context: "RAG" });
    const exact = proj("Exact", "AI/ML", ["RAG"]);
    expect(matchProjects("RAG", [stuffed, exact]).primary?.project).toBe(exact);
  });
});

describe("primary and supporting selection", () => {
  it("returns a primary and a different supporting project", () => {
    const r = matchProjects("RAG", LIB);
    expect(r.status).toBe("matched");
    expect(r.primary?.role).toBe("primary");
    expect(r.supporting?.role).toBe("supporting");
    expect(r.supporting?.project.projectId).not.toBe(r.primary?.project.projectId);
  });
  it("picks a supporting project that is matched by the keyword itself", () => {
    const r = matchProjects("RAG", [DOCS, REAL, SITE]);
    expect(r.primary?.project).toBe(DOCS);
    expect(r.supporting?.project).toBe(REAL);
    expect(r.supporting?.links[0]).toMatchObject({ to: "RAG", kind: "exact" });
  });
  it("picks a supporting project that shares a keyword with the primary even when the connection keyword does not match it", () => {
    const bot = proj("Hackathon Bot", "AI/ML", ["RAG", "Telegram"]);
    const helper = proj("Chat Helper", "SDE", ["Telegram", "Chatbots"]);
    const r = matchProjects("RAG", [bot, SITE, helper]);
    expect(r.primary?.project).toBe(bot);
    expect(r.supporting?.project).toBe(helper);
    expect(r.supporting?.links).toEqual([]); // not matched by the connection keyword itself
    expect(r.supporting?.primaryLinks.map((l) => [l.from, l.to, l.kind])).toEqual([["Telegram", "Telegram", "exact"]]);
  });
  it("a supporting project may also relate to the primary through alias groups", () => {
    const api = proj("Data API", "SDE", ["API", "Python"]);
    const r = matchProjects("Backend Engineering", [PAY, SITE, api]);
    expect(r.primary?.project).toBe(PAY);
    expect(r.supporting?.project).toBe(api);
    expect(r.supporting?.primaryLinks.map((l) => [l.from, l.to, l.kind])).toEqual([["Backend Engineering", "API", "related"], ["Python", "Python", "exact"]]);
  });
  it("returns only the primary when no other project is suitable (no unrelated project is forced in)", () => {
    const r = matchProjects("Voice AI", [VOICE, SITE]);
    expect(r.status).toBe("primary-only");
    expect(r.primary?.project).toBe(VOICE);
    expect(r.supporting).toBeNull();
  });
  it("never uses the same project twice, even in a one-project library", () => {
    const r = matchProjects("RAG", [DOCS]);
    expect(r.status).toBe("primary-only");
    expect(r.supporting).toBeNull();
  });
  it("same category alone does not make a project suitable", () => {
    const r = matchProjects("Voice AI", [VOICE, proj("Cats", "AI/ML", ["Image Captioning"])]);
    expect(r.supporting).toBeNull();
  });
});

describe("no selection", () => {
  it("reports no keyword for blank / whitespace / separators", () => {
    for (const k of [undefined, null, "", "   ", " , ; "]) expect(matchProjects(k, LIB)).toMatchObject({ status: "no-keyword", primary: null, supporting: null });
  });
  it("reports no projects for an empty library", () => {
    expect(matchProjects("RAG", [])).toMatchObject({ status: "no-projects", primary: null, supporting: null });
  });
  it("reports no match when nothing in the library fits", () => {
    expect(matchProjects("Blockchain", LIB)).toMatchObject({ status: "no-match", primary: null, supporting: null, keywords: ["Blockchain"] });
  });
  it("a project without saved keywords is never matched", () => {
    expect(matchProjects("RAG", [proj("Bare", "AI/ML", [])]).status).toBe("no-match");
  });
});

describe("it only selects, never invents or changes", () => {
  it("returns the member's own project objects untouched and leaves the input unchanged", () => {
    const frozen = LIB.map((p) => Object.freeze({ ...p, keywords: Object.freeze([...p.keywords]) as unknown as string[] }));
    const before = JSON.stringify(frozen);
    const r = matchProjects("RAG", frozen);
    expect(frozen).toContain(r.primary!.project);
    expect(frozen).toContain(r.supporting!.project);
    expect(JSON.stringify(frozen)).toBe(before);
  });
  it("does not depend on the clock or randomness", () => {
    const first = JSON.stringify(matchProjects("Voice AI, RAG, Backend Engineering", LIB));
    for (let i = 0; i < 5; i++) expect(JSON.stringify(matchProjects("Voice AI, RAG, Backend Engineering", LIB))).toBe(first);
  });
});
