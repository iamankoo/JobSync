/**
 * Anni's purpose-based project matcher, her explicit-software-role classification, her achievement sentence and the real project rows proposed for
 * her Project Library. Pure/offline: the 193 audited production drafts are replayed as fixtures (company, role, keyword only: no recipient data).
 */
import { readFileSync, writeFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { FIXED_EMAIL_TEMPLATES } from "@/config/fixed-email-templates";
import { PROJECT_MATCHING_V2_MEMBERS, usesProjectMatchingV2 } from "@/config/project-matching-v2";
import { MEMBER_RESUME_FILES, planResume, resumeKindFor, resumeKindForAnni, resumeKindForRole } from "@/config/resume-map";
import { categoryForRole, composeFixedEmail } from "@/lib/network-finder/fixed-template";
import { splitKeywords } from "@/lib/projects/keywords";
import { keywordForMember } from "@/lib/projects/member-keywords";
import { domainsOf, selectProjectsV2 } from "@/lib/projects/matching-v2";
import { FIXED_PROJECT_PROFILES } from "@/config/project-matching-v2";
import type { Project } from "@/lib/projects/types";
import { PROJECT_DESCRIPTION_MAX } from "@/lib/projects/types";
import { projectInputSchema } from "@/lib/validation/projects";

interface Row { Name: string; Description: string; TechStack: string; Context: string; Category: "AI/ML" | "SDE"; Keywords: string }
interface Audit { n: number; company: string; role: string; roleCategory: string; keyword: string; group: string; deployedProjects: string[]; resume: string }
const ROWS: Row[] = JSON.parse(readFileSync("tests/fixtures/anni-project-library-rows.json", "utf8"));
const AUDIT: Audit[] = JSON.parse(readFileSync("tests/fixtures/anni-audit-193.json", "utf8"));

const WRITE = "2026-11-29T00:00:00.000Z";
const toProject = (r: Row, i: number): Project => ({ projectId: `prj_test_${i}`, name: r.Name, description: r.Description, techStack: r.TechStack, context: r.Context, category: r.Category, keywords: splitKeywords(r.Keywords), createdAt: i === 0 ? "2026-11-28T19:03:48.263Z" : WRITE, updatedAt: WRITE });
const LIBRARY: Project[] = ROWS.map(toProject);
const proj = (over: Partial<Project> & { name: string }): Project => ({ projectId: `prj_${over.name}`, description: "A saved project.", techStack: "", context: "", category: "AI/ML", keywords: [], createdAt: WRITE, updatedAt: WRITE, ...over });

const anni = (jobTitle: string | undefined, projectKeyword?: string, library: readonly Project[] | null = LIBRARY) =>
  composeFixedEmail({ memberId: "anni", company: "Acme Labs", companyContext: "Acme Labs is a software company.", recipientName: "Priya Nair", ...(jobTitle ? { jobTitle } : {}), ...(projectKeyword ? { projectKeyword } : {}), library });
const FIXED_AIML = anni("Machine Learning Engineer");
const FIXED_SDE = anni("Backend Engineer");
const sections = (body: string) => body.split("\n\n");
const NAMES = [...FIXED_EMAIL_TEMPLATES.flatMap((t) => t.projects.map((p) => p.label)), ...LIBRARY.map((p) => p.name)];
const withoutProjects = (body: string) => sections(body).filter((p) => !NAMES.some((n) => p.startsWith(`${n}: `))).join("\n\n");
const SENT = "I ranked 88th in Bajaj HackRx 2025 among approximately 10,000 teams and cleared the initial rounds of the Smart India Hackathon twice.";

describe("the proposed Anni Project Library rows", () => {
  it("there are exactly the six new projects and the WOW Ai update; no approved fixed-template project is duplicated", () => {
    expect(ROWS.map((r) => r.Name)).toEqual(["WOW Ai", "NightOwl", "OpticalNet Simulator", "PathoView", "Verif-AI", "Dekh-Bhai", "AIVOA"]);
    expect(new Set(ROWS.map((r) => r.Name.toLowerCase())).size).toBe(ROWS.length);
    for (const fixed of ["DeepLens", "LocoPilot", "EdgeFlow", "JobSync"]) expect(ROWS.some((r) => r.Name.toLowerCase() === fixed.toLowerCase())).toBe(false);
  });

  it("every row passes the server validation (Description limit 500), and NightOwl is an SDE project", () => {
    expect(PROJECT_DESCRIPTION_MAX).toBe(500);
    for (const r of ROWS) {
      const parsed = projectInputSchema.safeParse({ name: r.Name, description: r.Description, techStack: r.TechStack, context: r.Context, category: r.Category, keywords: splitKeywords(r.Keywords) });
      expect(parsed.success, r.Name + (parsed.success ? "" : JSON.stringify(parsed.error.issues))).toBe(true);
    }
    expect(ROWS.find((r) => r.Name === "NightOwl")!.Category).toBe("SDE");
  });

  it("every Description explains the product (not a technology inventory): it never starts with, repeats or is built from the TechStack", () => {
    for (const r of ROWS) {
      const tech = r.TechStack.split(",").map((t) => t.replace(/\(.*\)/, "").trim().toLowerCase()).filter((t) => t.length > 2);
      const d = r.Description.toLowerCase();
      const first = d.replace(/^(a|an|the)\s+/, "").split(/\s+/)[0];
      for (const t of tech) expect(first === t, `${r.Name} starts with the technology ${t}`).toBe(false);
      expect(tech.filter((t) => d.includes(t)).length, `${r.Name} names too many technologies`).toBeLessThanOrEqual(4);
      expect(r.Description).not.toMatch(/Built with|Tech stack|TechStack/i);
      expect(r.Description.length).toBeGreaterThan(250);
      expect(r.Description).toMatch(/[.)]$/);
    }
  });

  it("WOW Ai explains the call assistant and keeps the caution that a live Plivo call is not yet proven (in its Context)", () => {
    const wow = ROWS[0];
    expect(wow.Description).toMatch(/call assistant/);
    expect(wow.Description).toMatch(/English, Hindi or Hinglish/);
    expect(wow.Description).not.toMatch(/FastAPI|PostgreSQL|Flutter|Whisper|Plivo/);
    expect(wow.Context).toMatch(/not yet been proven on a real live phone call/);
    expect(wow.Keywords).toBe("Voice AI, Conversational AI, Speech Recognition, Speech Synthesis, Multilingual AI, NLP, Telephony, Call Automation, Intent Classification, Voice Agents");
  });

  it("Verif-AI keeps production model v2 separate from the newer E4 model", () => {
    const v = ROWS.find((r) => r.Name === "Verif-AI")!;
    expect(v.Description).toMatch(/production model/);
    expect(v.Description).not.toMatch(/0\.831|0\.688|0\.980|E4/);
    expect(v.Context).toMatch(/failed the frozen production-promotion rule/);
  });
});

describe("role classification for Anni (template and resume use the same rule)", () => {
  const SDE_ROLES = ["Backend Engineer", "Backend Developer", "Full Stack Engineer", "Full Stack Developer", "Fullstack Developer", "Software Engineer", "Software Developer", "SDE", "SDE Intern", "Software Development Engineer", "Platform Engineer", "Systems Engineer", "Application Engineer", "Software Engineer (AI)", "Backend Engineer - AI Platform", "Software Engineer, Machine Learning Platform"];
  const AIML_ROLES = ["Machine Learning Engineer", "AI Engineer", "Applied AI Engineer", "Agentic AI Engineer", "LLM Engineer", "AI Software Engineer", "Computer Vision Engineer", "NLP Engineer", "Generative AI Developer"];
  it("explicit software / backend / full stack / SDE / platform / systems roles are SDE (template, resume and project pool), never AI/ML", () => {
    for (const r of SDE_ROLES) {
      expect(resumeKindForAnni(r), r).toBe("SDE");
      expect(categoryForRole(r, "anni"), r).toBe("SDE");
      expect(planResume("anni", r, [{ fileName: "Aniket_Raj_SDE.pdf", mimeType: "application/pdf" }, { fileName: "Aniket-Raj-AIML.pdf", mimeType: "application/pdf" }]), r).toMatchObject({ status: "use", kind: "SDE", fileName: "Aniket_Raj_SDE.pdf" });
    }
  });
  it("AI/ML roles use the AI/ML template and resume", () => {
    for (const r of AIML_ROLES) {
      expect(resumeKindForAnni(r), r).toBe("AIML");
      expect(categoryForRole(r, "anni"), r).toBe("AIML");
      expect(planResume("anni", r, [{ fileName: "Aniket-Raj-AIML.pdf", mimeType: "application/pdf" }, { fileName: "Aniket_Raj_SDE.pdf", mimeType: "application/pdf" }]), r).toMatchObject({ status: "use", kind: "AIML", fileName: "Aniket-Raj-AIML.pdf" });
    }
  });
  it("DevOps, Data and pure front-end roles keep their existing resumes; an unclear role is SDE as before", () => {
    expect(resumeKindForAnni("DevOps Engineer")).toBe("DevOps");
    expect(resumeKindForAnni("Site Reliability Engineer")).toBe("DevOps");
    expect(resumeKindForAnni("Data Engineer")).toBe("Data");
    expect(resumeKindForAnni("Data Scientist")).toBe("Data");
    expect(resumeKindForAnni("Frontend Developer")).toBe("WebD");
    expect(resumeKindForAnni("Web Developer")).toBe("WebD");
    expect(resumeKindForAnni("Site Reliability Engineer")).toBe(resumeKindForRole("Site Reliability Engineer"));
    expect(resumeKindForAnni("Something Else")).toBe("SDE");
    expect(resumeKindForAnni("")).toBe("SDE");
  });
  it("Lakshya and Rishi keep the ORIGINAL classification, byte for byte", () => {
    for (const r of [...SDE_ROLES, ...AIML_ROLES, "Platform Engineer", "Full Stack Developer", "Frontend Developer", "Data Engineer", "DevOps Engineer"]) {
      for (const m of ["lukky", "rishii"] as const) expect(resumeKindFor(m, r), `${m} ${r}`).toBe(resumeKindForRole(r));
    }
    expect(resumeKindForRole("Platform Engineer")).toBe("DevOps");
    expect(resumeKindForRole("Software Engineer, Machine Learning Platform")).toBe("AIML");
    expect(Object.keys(MEMBER_RESUME_FILES.lukky)).toEqual(["AIML", "SDE"]);
  });
  it("the matcher is enabled for Anni only", () => {
    expect(PROJECT_MATCHING_V2_MEMBERS).toEqual(["anni"]);
    expect(usesProjectMatchingV2("anni")).toBe(true);
    expect(usesProjectMatchingV2("lukky")).toBe(false);
    expect(usesProjectMatchingV2("rishii")).toBe(false);
  });
});

describe("purpose matching: what a keyword means decides, technology alone never does", () => {
  const pair = (body: string) => sections(body).filter((p) => NAMES.some((n) => p.startsWith(`${n}: `))).map((p) => p.split(": ")[0]);

  it("Voice AI and Conversational AI roles select WOW Ai for the first slot and keep the approved LocoPilot", () => {
    for (const kw of ["Voice AI", "Conversational AI", "Voice AI, telephony, real-time audio", "Healthcare voice AI, AI receptionist", "Speech Recognition, Voice AI SDK"]) {
      const out = anni("Applied AI Engineer", kw);
      expect(pair(out.body), kw).toEqual(["WOW Ai", "LocoPilot"]);
      expect(out.body).toContain(`WOW Ai: ${ROWS[0].Description}`);
      expect(out.matchStatus).toBe("primary-only");
    }
  });
  it("Agentic AI, RAG, MCP and multi-agent keywords keep the approved DeepLens and LocoPilot (they are the stronger evidence)", () => {
    for (const kw of ["Agentic AI", "RAG", "MCP", "AI Coding Agents", "Multi-Agent Systems", "Rag, Agentic Ai", "Agentic AI, MCP, tool integrations", "LangGraph, Multi-Agent Workflows", "RAG, agent memory, document retrieval"]) {
      const out = anni("Agentic AI Engineer", kw);
      expect(out.body, kw).toBe(FIXED_AIML.body);
    }
  });
  it("computer-vision and document-intelligence keywords select Verif-AI / AIVOA, with the other approved project kept", () => {
    expect(pair(anni("Machine Learning Engineer", "Computer Vision, deepfake detection").body)).toEqual(["Verif-AI", "LocoPilot"]);
    expect(pair(anni("Applied AI Engineer", "Document Intelligence, OCR").body)).toEqual(["AIVOA", "LocoPilot"]);
  });
  it("two genuinely winning library projects replace both approved projects", () => {
    const out = anni("Applied AI Engineer", "Voice AI, Computer Vision");
    expect(pair(out.body)).toEqual(["WOW Ai", "Verif-AI"]);
    expect(out.matchStatus).toBe("matched");
    expect(out.projects).toEqual(["WOW Ai", "Verif-AI"]);
    for (const f of ["DeepLens", "LocoPilot"]) expect(out.body).not.toContain(`${f}: `);
  });
  it("generic ML / data / analytics / LLM keywords are broad: they never replace an approved project", () => {
    for (const kw of ["Machine Learning", "Deep Learning", "Data Analytics", "Applied AI", "LLMs", "AI Platform, Data Analytics", "NLP, forecasting, decision support"]) expect(anni("Machine Learning Engineer", kw).body, kw).toBe(FIXED_AIML.body);
  });
  it("technology-only keywords (backend, Python, FastAPI, PostgreSQL, Docker, API, ...) never qualify any project, for either kind of role", () => {
    const TECH = ["Python", "FastAPI", "PostgreSQL", "Docker", "API", "REST APIs", "Backend", "Backend Engineering", "backend integrations", "Python backend", "TypeScript backend", "Microservices", "SQL", "Redis", "React", "Flutter", "WebSockets", "FastAPI, PostgreSQL, Docker, Python, API, Backend"];
    for (const kw of TECH) {
      expect(anni("Backend Engineer", kw).body, `SDE ${kw}`).toBe(FIXED_SDE.body);
      expect(anni("Machine Learning Engineer", kw).body, `AIML ${kw}`).toBe(FIXED_AIML.body);
    }
    for (const kw of TECH) for (const h of domainsOf(kw)) expect(h.domain.techOnly || h.domain.id === "systems" || h.domain.id === "fullstack" || h.domain.id === "realtime", `${kw} -> ${h.domain.id}`).toBe(true);
  });
  it("category eligibility: an AI/ML project never enters an SDE role and an SDE project never enters an AI/ML role", () => {
    for (const kw of ["Voice AI", "Computer Vision", "Document Intelligence", "FastAPI", "Python", "Deep Learning", "Voice AI, Computer Vision, FastAPI, PostgreSQL"]) {
      const out = anni("Backend Engineer", kw);
      expect(out.body, kw).toBe(FIXED_SDE.body);
      expect(out.projects).toEqual(["EdgeFlow", "JobSync"]);
    }
    for (const kw of ["Browser Automation, Playwright, Human-in-the-Loop", "WebRTC, Screen Sharing", "Network Simulation, Systems Programming"]) expect(anni("Applied AI Engineer", kw).body, kw).toBe(FIXED_AIML.body);
  });
  it("NightOwl qualifies for an SDE role only when its automation relevance is real; Dekh-Bhai, OpticalNet and PathoView likewise", () => {
    expect(pair(anni("Software Engineer", "Browser Automation, Playwright, Human-in-the-Loop").body)).toEqual(["NightOwl", "JobSync"]);
    expect(pair(anni("Backend Engineer", "WebRTC, Real-Time Streaming").body)).toEqual(["Dekh-Bhai", "JobSync"]);
    expect(pair(anni("Systems Engineer", "Network Simulation, Discrete-Event Simulation, Graph Algorithms").body)).toEqual(["OpticalNet Simulator", "JobSync"]);
    expect(pair(anni("Full Stack Engineer", "Real-Time Collaboration, WebSockets, Full-Stack").body)).toEqual(["PathoView", "JobSync"]);
    // a clear single purpose is enough when NightOwl does exactly that and the approved EdgeFlow does not; JobSync (automation too) stays
    expect(pair(anni("Software Engineer", "Browser Automation").body)).toEqual(["NightOwl", "JobSync"]);
    // but a purpose the approved projects already cover does not make a library project win
    expect(anni("Software Engineer", "Workflow Automation, Job Search Automation, Outreach Automation").body).toBe(FIXED_SDE.body);
  });
  it("one winning library project replaces exactly ONE approved project; the other approved text stays byte for byte", () => {
    const out = anni("Applied AI Engineer", "Voice AI");
    const locoText = FIXED_EMAIL_TEMPLATES.find((t) => t.memberId === "anni" && t.category === "AIML")!.projects[1].text;
    expect(out.body).toContain(`LocoPilot: ${locoText}`);
    expect(withoutProjects(out.body)).toBe(withoutProjects(FIXED_AIML.body));
  });
});

describe("fallbacks and invalid inputs always give the approved template", () => {
  it("no keyword, no match, empty library, unavailable library", () => {
    expect(anni("Applied AI Engineer", undefined).body).toBe(FIXED_AIML.body);
    expect(anni("Applied AI Engineer", "Quantum Computing").body).toBe(FIXED_AIML.body);
    expect(anni("Applied AI Engineer", "Voice AI", []).body).toBe(FIXED_AIML.body);
    expect(anni("Applied AI Engineer", "Voice AI", null).body).toBe(FIXED_AIML.body);
    expect(anni("Backend Engineer", "Backend endgineering").body).toBe(FIXED_SDE.body);
  });
  it("a project with a missing Description, or one with placeholder-like text, never replaces an approved project", () => {
    expect(anni("Applied AI Engineer", "Voice AI", [{ ...LIBRARY[0], description: "" }]).body).toBe(FIXED_AIML.body);
    expect(anni("Applied AI Engineer", "Voice AI", [{ ...LIBRARY[0], description: "   " }]).body).toBe(FIXED_AIML.body);
    expect(anni("Applied AI Engineer", "Voice AI", [{ ...LIBRARY[0], description: "Calls [Company Name] customers." }]).body).toBe(FIXED_AIML.body);
    expect(anni("Applied AI Engineer", "Voice AI", [{ ...LIBRARY[0], description: "Pair-built with Lakshya Singh." }]).body).toBe(FIXED_AIML.body);
  });
  it("duplicate project names: one copy is used; a saved copy of an approved project is ignored", () => {
    const wow2 = { ...LIBRARY[0], projectId: "prj_dup", description: "A later duplicate that must not be used.", createdAt: WRITE };
    const out = anni("Applied AI Engineer", "Voice AI", [wow2, LIBRARY[0]]);
    expect(out.body).toContain(`WOW Ai: ${ROWS[0].Description}`);
    expect(out.body).not.toContain("later duplicate");
    expect(anni("Applied AI Engineer", "Agentic AI", [proj({ name: "DeepLens", keywords: ["Agentic AI", "Deep Research"], description: "My own version." })]).body).toBe(FIXED_AIML.body);
  });
  it("the matcher never invents text: a selected project line is exactly '<saved name>: <saved Description>'", () => {
    const out = anni("Applied AI Engineer", "Voice AI");
    expect(out.body).toContain(`\n\nWOW Ai: ${ROWS[0].Description}\n\n`);
    for (const never of ["Python, FastAPI", "532 passed", "27/27", "Context", "TechStack"]) expect(out.body).not.toContain(never);
  });
});

describe("per-member keyword tags: a shared keyword cannot steer another member's selection", () => {
  it("untagged text is shared by everybody; tagged parts are for that member only", () => {
    for (const m of ["anni", "lukky", "rishii"] as const) expect(keywordForMember(m, "Voice AI, RAG")).toBe("Voice AI, RAG");
    expect(keywordForMember("anni", "Rag, Agentic Ai [lukky] KodEx, Docker [anni] Voice AI")).toBe("Voice AI");
    expect(keywordForMember("lukky", "Rag, Agentic Ai [lukky] KodEx, Docker [anni] Voice AI")).toBe("KodEx, Docker");
    expect(keywordForMember("rishii", "Rag, Agentic Ai [lukky] KodEx [anni] Voice AI")).toBe("Rag, Agentic Ai");
    expect(keywordForMember("anni", "[lukky] RAG")).toBe("");
    expect(keywordForMember("anni", "")).toBe("");
    expect(keywordForMember("anni", undefined)).toBe("");
    expect(keywordForMember("anni", "[ANNI] Voice AI,  ,")).toBe("Voice AI");
  });
  it("a keyword tagged for Lakshya leaves Anni's draft as the approved template", () => {
    expect(anni("Applied AI Engineer", keywordForMember("anni", "[lukky] Voice AI")).body).toBe(FIXED_AIML.body);
    expect(anni("Applied AI Engineer", keywordForMember("anni", "[anni] Voice AI [lukky] RAG")).body).toContain("WOW Ai: ");
  });
});

describe("Lakshya and Rishi are unchanged (original matcher)", () => {
  it("the original keyword matcher still selects a library project for them by keyword", () => {
    for (const m of ["lukky", "rishii"] as const) {
      const out = composeFixedEmail({ memberId: m, company: "Acme Labs", recipientName: "Priya", jobTitle: "Machine Learning Engineer", projectKeyword: "FastAPI", library: [proj({ name: "Mine", keywords: ["FastAPI"], description: "Their own project." })] });
      expect(out.projects[0], m).toBe("Mine");
      expect(out.body).toContain("Mine: Their own project.");
    }
  });
  it("their templates carry no achievement sentence and keep their own links and the GitNexus line", () => {
    for (const t of FIXED_EMAIL_TEMPLATES.filter((x) => x.memberId !== "anni")) {
      expect(t.outro.join(" ")).not.toContain("HackRx");
      expect(t.intro.join(" ") + t.outro.join(" ")).not.toContain("Smart India Hackathon");
    }
    const lAi = FIXED_EMAIL_TEMPLATES.find((t) => t.memberId === "lukky" && t.category === "AIML")!;
    expect(lAi.signature).toContain("GitNexus PR #4126");
    expect(lAi.intro.join(" ")).toContain("PR that removed a duplicate COBOL parser test");
  });
});

describe("the achievement sentence in both Aniket templates", () => {
  it("sits directly after the existing DSA sentence, once, with all other wording unchanged", () => {
    const ai = FIXED_AIML.body;
    const sde = FIXED_SDE.body;
    expect(ai).toContain(`This has helped me develop strong problem-solving skills. ${SENT} Alongside my AI/ML experience, I also have strong backend engineering skills and experience building reliable APIs and backend systems.`);
    expect(sde).toContain(`which has strengthened my problem-solving abilities. ${SENT} Alongside my backend engineering experience, I also have experience building AI/ML applications, working with LLMs, RAG pipelines, and multi-agent systems.`);
    for (const b of [ai, sde]) expect(b.split("Bajaj HackRx 2025").length - 1).toBe(1);
    expect(ai).toContain("I've also solved 650+ DSA problems on CodeChef, achieving a peak rating of 1800 (4-star).");
    expect(sde).toContain("I've solved 650+ DSA problems on CodeChef, achieving a peak rating of 1800 (4-star),");
  });
});

describe("the 193 audited production drafts replayed through the Anni matcher", () => {
  const results = AUDIT.map((a) => {
    const kind = resumeKindForAnni(a.role);
    const out = anni(a.role, a.keyword || undefined);
    const plain = anni(a.role, undefined);
    return { a, kind, out, plain, picked: out.projects };
  });

  it("the fixtures are the 193 audited drafts (28 strong, 39 moderate, 20 weak or wrong WOW Ai cases, 47 no-match, 59 without a keyword)", () => {
    const g = (x: string) => AUDIT.filter((a) => a.group === x).length;
    expect(AUDIT.length).toBe(193);
    expect([g("strong"), g("moderate"), g("weak") + g("sde-wrong"), g("kw-no-match"), g("no-keyword")]).toEqual([28, 39, 20, 47, 59]);
    expect(AUDIT.some((a) => /@/.test(JSON.stringify(a)))).toBe(false);
  });
  it("28 strong matches stay eligible: WOW Ai is selected, with an approved project kept", () => {
    for (const r of results.filter((x) => x.a.group === "strong")) {
      expect(r.picked, `${r.a.company}: ${r.a.keyword}`).toContain("WOW Ai");
      expect(r.picked.some((p) => p === "DeepLens" || p === "LocoPilot" || p === "Verif-AI" || p === "AIVOA")).toBe(true);
    }
  });
  // WOW Ai is a voice / conversational-AI project: it is allowed only when a keyword really means that (a voice-domain synonym), never through
  // "Agentic AI", RAG, backend, data or generic LLM links.
  const voiceMeaning = (kw: string) => splitKeywords(kw).some((k) => domainsOf(k).some((h) => h.domain.id === "voice" && h.strength >= 85));
  it("39 moderate Agentic AI matches are re-assessed against DeepLens and LocoPilot: WOW Ai only when the keywords really mean voice/conversational AI, and an approved agent project stays", () => {
    for (const r of results.filter((x) => x.a.group === "moderate")) {
      if (!voiceMeaning(r.a.keyword)) expect(r.picked, `${r.a.company}: ${r.a.keyword}`).not.toContain("WOW Ai");
      expect(r.picked.some((p) => p === "DeepLens" || p === "LocoPilot"), `${r.a.company}`).toBe(true);
    }
  });
  it("19 weak matches are rejected or correctly reassigned (WOW Ai never through a generic link)", () => {
    for (const r of results.filter((x) => x.a.group === "weak")) if (!voiceMeaning(r.a.keyword)) expect(r.picked, `${r.a.company}: ${r.a.keyword}`).not.toContain("WOW Ai");
  });
  it("Clinikally Backend Engineer keeps the SDE template, the SDE resume and EdgeFlow + JobSync", () => {
    const c = results.find((x) => x.a.company === "Clinikally")!;
    expect(c.kind).toBe("SDE");
    expect(c.out.category).toBe("SDE");
    expect(c.out.projects).toEqual(["EdgeFlow", "JobSync"]);
    expect(c.out.body).toBe(FIXED_SDE.body.replace("Hi Priya,", "Hi Priya,"));
    expect(planResume("anni", c.a.role, [{ fileName: "Aniket_Raj_SDE.pdf", mimeType: "application/pdf" }, { fileName: "Aniket-Raj-AIML.pdf", mimeType: "application/pdf" }])).toMatchObject({ kind: "SDE", fileName: "Aniket_Raj_SDE.pdf" });
  });
  it("no keyword: the approved template exactly; every draft: Hi greeting, the achievement sentence, and non-project content identical to the approved template", () => {
    for (const r of results) {
      expect(r.out.body.startsWith("Hi Priya,\n\n")).toBe(true);
      expect(r.out.body).toContain(SENT);
      expect(withoutProjects(r.out.body), r.a.company).toBe(withoutProjects(r.plain.body));
      if (r.a.group === "no-keyword") expect(r.out.body).toBe(r.plain.body);
      expect(r.out.category).toBe(r.kind === "AIML" ? "AIML" : "SDE");
    }
  });
  it("every library project that is selected has real purpose evidence and the right category (no technology-only or wrong-category pick)", () => {
    for (const r of results) {
      const kind = r.kind === "AIML" ? "AIML" : "SDE";
      const profiles = FIXED_PROJECT_PROFILES.anni!;
      const tpl = FIXED_EMAIL_TEMPLATES.find((t) => t.memberId === "anni" && t.category === (kind === "AIML" ? "AIML" : "SDE"))!;
      const sel = selectProjectsV2({
        roleKind: kind,
        keywords: splitKeywords(r.a.keyword),
        library: LIBRARY,
        fixed: tpl.projects.map((p) => ({ label: p.label, keywords: profiles.find((x) => p.label.startsWith(x.label))!.keywords, category: kind === "AIML" ? "AI/ML" : "SDE" })),
      });
      for (const s of sel.slots) if (s.kind === "library") {
        expect(s.evidence, `${r.a.company}: ${s.project.name}`).toBeGreaterThanOrEqual(85);
        expect(s.project.category).toBe(kind === "AIML" ? "AI/ML" : "SDE");
      }
    }
  });
  it("summary of how the audit changes (printed for the review report)", () => {
    const stat = (g: string) => {
      const rs = results.filter((x) => x.a.group === g);
      return { n: rs.length, sameAsDeployed: rs.filter((r) => JSON.stringify(r.picked) === JSON.stringify(r.a.deployedProjects)).length, nowFixedTemplate: rs.filter((r) => r.out.projectSource === "fixed").length, nowWow: rs.filter((r) => r.picked.includes("WOW Ai")).length, otherLibrary: rs.filter((r) => r.picked.some((p) => ["Verif-AI", "AIVOA", "NightOwl", "PathoView", "Dekh-Bhai", "OpticalNet Simulator"].includes(p))).length };
    };
    const summary = Object.fromEntries(["strong", "moderate", "weak", "sde-wrong", "kw-no-match", "no-keyword"].map((g) => [g, stat(g)]));
    if (process.env.ANNI_AUDIT_OUT) writeFileSync(process.env.ANNI_AUDIT_OUT, JSON.stringify({ summary, rows: results.map((r) => ({ n: r.a.n, company: r.a.company, role: r.a.role, keyword: r.a.keyword, group: r.a.group, deployed: r.a.deployedProjects, now: r.picked, resumeKind: r.kind })) }, null, 1));
    expect(summary.strong.nowWow).toBeGreaterThanOrEqual(26);
    expect(summary["sde-wrong"].nowFixedTemplate).toBe(1);
  });
});
