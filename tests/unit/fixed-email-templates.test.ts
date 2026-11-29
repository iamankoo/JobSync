import { describe, expect, it } from "vitest";
import { FIXED_EMAIL_TEMPLATES } from "@/config/fixed-email-templates";
import { MEMBERS, type MemberId } from "@/config/members";
import { categoryForRole, companyDetail, composeFixedEmail, renderProject, validateFixedEmail, type FixedEmailInput } from "@/lib/network-finder/fixed-template";
import type { Project } from "@/lib/projects/types";

/**
 * The six approved templates (config/fixed-email-templates.ts). Their wording is spelled out AGAIN here, independently of the config, so an
 * accidental edit of approved text fails a test. Only recipient, company, role and one company detail are ever filled in.
 */
const CTX = "Acme Labs is a payments company serving online marketplaces.";
const DETAIL = "its work as a payments company serving online marketplaces";
const LEAD = "Some of my projects that align with your company's work include:";
const ATTACH = (kind: string) => `I've attached my ${kind} resume for your consideration. Would you be open to a brief conversation about potential opportunities?`;

interface Expected {
  member: MemberId;
  role: string;
  subjectRole: string;
  intro: string[];
  lead: string;
  projects: string[];
  outro: string[];
  signature: string[];
}

const APPROVED: Record<string, Expected> = {
  "anni-AIML": {
    member: "anni", role: "Machine Learning Engineer", subjectRole: "Machine Learning Engineer",
    intro: [
      "I'm Aniket Raj, a Computer Science undergraduate specializing in AI and Data Science at IIIT Manipur. My interests lie in applied AI, building multi-agent systems, and developing practical LLM-powered applications.",
      "During my internship at Codec Technologies as an Artificial Intelligence Intern, I built AI-powered features using LLMs, prompt engineering, and OpenAI/Gemini APIs. I also developed retrieval pipelines involving chunking, indexing, and embeddings for context-aware query resolution, helping automate reporting and reduce manual effort by 60%.",
    ],
    lead: LEAD,
    projects: [
      "DeepLens: Architected an enterprise multi-agent RAG platform with routing, retrieval, reasoning, and response-generation agents. Built an asynchronous FastAPI backend with hybrid semantic search using ChromaDB and FAISS, alongside a React and TypeScript interface supporting citations, session memory, and multiple LLM providers.",
      "LocoPilot: Engineered an autonomous multi-agent AI software engineer that converts natural-language requirements into code. Integrated LangGraph, MCP servers, GitHub APIs, and persistent memory to support code generation, self-healing workflows, and automated PR generation.",
    ],
    outro: [
      "I've also solved 650+ DSA problems on CodeChef, achieving a peak rating of 1800 (4-star). This has helped me develop strong problem-solving skills. I ranked 88th in Bajaj HackRx 2025 among approximately 10,000 teams and cleared the initial rounds of the Smart India Hackathon twice. Alongside my AI/ML experience, I also have strong backend engineering skills and experience building reliable APIs and backend systems.",
      `I was particularly interested in Acme Labs because of ${DETAIL}. I'd love to explore an AI Engineering or Applied AI opportunity with your team.`,
      ATTACH("AI-focused"),
    ],
    signature: ["Best,", "Aniket Raj", "GitHub: https://github.com/iamankoo", "LinkedIn: https://www.linkedin.com/in/raj-aniket/"],
  },
  "anni-SDE": {
    member: "anni", role: "Backend Engineer", subjectRole: "Backend Engineer",
    intro: [
      "I'm Aniket Raj, a Computer Science undergraduate specializing in AI and Data Science at IIIT Manipur. I enjoy building reliable software systems, designing backend architectures, and solving practical engineering problems.",
      "I have experience working with C++, Python, JavaScript, TypeScript, Node.js, FastAPI, PostgreSQL, Redis, Docker, and asynchronous processing systems.",
    ],
    lead: LEAD,
    projects: [
      "EdgeFlow: Built a C++20 API gateway, service-discovery, and load-balancing system using asynchronous networking with Boost.Asio and Boost.Beast. It includes a PostgreSQL-backed service registry, TCP/HTTP health checks, reverse-proxy request forwarding, and health-aware routing to manage backend service instances.",
      "JobSync: Developed a job-search and personalized outreach automation platform that researches companies, identifies relevant opportunities, selects role-specific resumes, and generates personalized Gmail drafts. Integrated company research, profile data, resume mapping, and outreach workflows to streamline the job application process while keeping email sending under manual control.",
    ],
    outro: [
      "I've solved 650+ DSA problems on CodeChef, achieving a peak rating of 1800 (4-star), which has strengthened my problem-solving abilities. I ranked 88th in Bajaj HackRx 2025 among approximately 10,000 teams and cleared the initial rounds of the Smart India Hackathon twice. Alongside my backend engineering experience, I also have experience building AI/ML applications, working with LLMs, RAG pipelines, and multi-agent systems.",
      `I was particularly interested in Acme Labs because of ${DETAIL}, and I'd love to explore how I could contribute to your engineering team.`,
      ATTACH("SDE-focused"),
    ],
    signature: ["Best,", "Aniket Raj", "GitHub: https://github.com/iamankoo", "LinkedIn: https://www.linkedin.com/in/raj-aniket/"],
  },
  "lukky-AIML": {
    member: "lukky", role: "AI Engineer", subjectRole: "AI Engineer",
    intro: [
      "I'm Lakshya Singh, a Computer Science student specializing in AI and Data Science at IIIT Manipur. My interests lie in applied AI, building intelligent systems, and developing practical AI-powered applications.",
      "I recently contributed to GitNexus, a project by Akon Labs (YC S26), by submitting an open-source PR that removed a duplicate COBOL parser test while preserving regression coverage. I verified the change locally with 227 focused tests.",
    ],
    lead: LEAD,
    projects: [
      "DarwixAI: Built a voice agent using FastAPI and ChromaDB to retrieve relevant loan-policy passages during calls and maintain context for follow-up questions.",
      "KodEx: Developed a software engineering agent using LangGraph and FastAPI that retrieves repository context and validates code changes through automated tests in isolated Docker workspaces.",
    ],
    outro: [
      `I enjoy building AI systems that connect retrieval, agent workflows, and reliable software infrastructure. I came across Acme Labs and was particularly interested in ${DETAIL}. I'd love to explore an AI Engineering or Applied AI internship with your team.`,
      "I've attached my AI-focused resume for your consideration and would be happy to share further details about my work. Would you be open to a brief conversation about potential opportunities?",
    ],
    signature: ["Best,", "Lakshya Singh", "GitHub: https://github.com/lukkydiwan", "LinkedIn: https://www.linkedin.com/in/lakshya-singh-243510302/", "GitNexus PR #4126"],
  },
  "lukky-SDE": {
    member: "lukky", role: "Software Engineer", subjectRole: "Software Engineer",
    intro: [
      "I’m Lakshya Singh, a Computer Science undergraduate specializing in Artificial Intelligence and Data Science at IIIT Manipur. I’m reaching out to express my interest in the Software Engineer opportunity at Acme Labs.",
      "I have experience working with C++, JavaScript, TypeScript, Python, Node.js, Express.js, FastAPI, PostgreSQL, Redis, Docker, and asynchronous processing systems.",
      "I also contribute to open-source projects. Recently, I contributed to GitNexus, a project by Akon Labs (YC S26), through PR #4126. I removed a duplicate COBOL parser test while preserving regression coverage, and verified the change locally with 227 focused tests.",
    ],
    lead: "Some of my projects relevant to software engineering include:",
    projects: [
      "Load GO — C++ API Gateway, Service Discovery & Load Balancer: I built a backend traffic-management system using C++ with TCP/HTTP, PostgreSQL, Redis, and Docker. It brings together service discovery, health-aware routing, request forwarding, and load balancing, with strategies such as Round Robin, Least Connections, Weighted Routing, and Consistent Hashing. The design also focuses on operational reliability through connection management, timeouts, retries, and circuit-breaker-style failure handling.",
      "QueueSaathi: A clinic queue-management system that uses Redis to coordinate concurrent bookings and Socket.IO to keep the staff dashboard synchronized in real time.",
    ],
    outro: [
      `I enjoy building reliable backend systems, working with databases and distributed components, and solving practical engineering problems. I was particularly interested in ${DETAIL}, and I’d value the opportunity to discuss how I could contribute to your team.`,
      "Would you be available for a brief conversation?",
    ],
    signature: ["Best regards,", "Lakshya Singh", "Computer Science and Engineering (AI & DS), IIIT Manipur", "GitHub: https://github.com/lukkydiwan | LinkedIn: https://www.linkedin.com/in/lakshya-singh-243510302/"],
  },
  "rishii-AIML": {
    member: "rishii", role: "Applied AI Engineer", subjectRole: "Applied AI Engineer",
    intro: [
      "I am Rishi Raj, a Computer Science undergraduate specializing in AI and Data Science at IIIT Manipur, graduating in June 2027. My interests lie in applied AI, machine learning, and building practical AI-powered systems.",
      "I have experience working with Python, FastAPI, PostgreSQL, pgvector, RAG, vector search, reranking, LLM agents, and MCP. I enjoy developing AI capabilities that solve practical engineering problems.",
    ],
    lead: LEAD,
    projects: [
      "CodeScout – AI Codebase Assistant: Built a repository-aware RAG pipeline combining code-aware chunking, hybrid full-text and vector retrieval, and reranking, improving Hit@5 from 60% to 82% on a 50-question evaluation set. Also implemented an agent execution loop with six tools for code analysis and debugging tasks.",
      "HookForge: Developed a webhook debugging platform integrating Gemini API with Redis and BullMQ workers to process AI-powered payload explanations asynchronously, keeping webhook acknowledgements under 50 ms.",
    ],
    outro: [
      "I enjoy solving engineering problems and building reliable systems that combine backend infrastructure with practical AI capabilities. I am an ICPC Asia West Regionalist and Codeforces Specialist, reflecting my analytical and problem-solving skills.",
      `I came across Acme Labs and was interested in ${DETAIL}. I would be excited to contribute as an AI/ML Engineer, Applied AI Engineer, or Machine Learning Engineer.`,
      "I've attached my resume for your consideration. Would you be available for a brief conversation about potential opportunities?",
    ],
    signature: ["Best regards,", "Rishi Raj", "B.Tech CSE (AI & Data Science), IIIT Manipur", "Email: happy.rishi2004@gmail.com", "Phone: +91 93046 31935", "LinkedIn: https://www.linkedin.com/in/rishi-raj-8bb5a8366/", "GitHub: https://github.com/Rishi-Ra-1j"],
  },
  "rishii-SDE": {
    member: "rishii", role: "Backend Developer", subjectRole: "Backend Developer",
    intro: [
      "I am Rishi Raj, a Computer Science undergraduate specializing in AI and Data Science at IIIT Manipur, graduating in June 2027. My primary interests lie in backend engineering, software development, and building reliable, scalable applications.",
      "I have experience working with C++, JavaScript, TypeScript, Python, Node.js, Express.js, FastAPI, PostgreSQL, Redis, Docker, and asynchronous processing systems.",
    ],
    lead: LEAD,
    projects: [
      "UnityFund: Built a full-stack crowdfunding platform using React, TypeScript, Node.js, Express.js, and PostgreSQL. Implemented reliable donation workflows using PostgreSQL transactions, row-level locking, and idempotency keys to prevent duplicate transactions under concurrent requests. Also developed scheduled background jobs and integration tests for authentication, donations, and concurrent requests.",
      "HookForge: Developed a webhook debugging platform using Node.js, PostgreSQL, Redis, and BullMQ, featuring persistent request capture, real-time updates, background workers, and automated retries. Containerized the services using Docker Compose.",
    ],
    outro: [
      "I have strong foundations in Data Structures and Algorithms, Object-Oriented Programming, DBMS, and software engineering. I am an ICPC Asia West Regionalist and Codeforces Specialist, with 1,100+ problems solved on Codeforces.",
      `I came across Acme Labs and was interested in ${DETAIL}. I would be excited to contribute as a Software Engineer or Backend Developer.`,
      "I've attached my resume for your consideration. Would you be available for a brief conversation about potential opportunities?",
    ],
    signature: ["Best regards,", "Rishi Raj", "B.Tech CSE (AI & Data Science), IIIT Manipur", "Email: happy.rishi2004@gmail.com", "Phone: +91 93046 31935", "LinkedIn: https://www.linkedin.com/in/rishi-raj-8bb5a8366/", "GitHub: https://github.com/Rishi-Ra-1j"],
  },
};

const base = (e: Expected, over: Partial<FixedEmailInput> = {}): FixedEmailInput => ({ memberId: e.member, company: "Acme Labs", companyContext: CTX, recipientName: "Priya Nair", jobTitle: e.role, ...over });
const expectedBody = (e: Expected, projects = e.projects) => [`Hi Priya,`, ...e.intro, e.lead, ...projects, ...e.outro, e.signature.join("\n")].join("\n\n");

const FIXED_SECOND: Record<string, string> = { "anni-AIML": "LocoPilot", "anni-SDE": "JobSync", "lukky-AIML": "KodEx", "lukky-SDE": "QueueSaathi", "rishii-AIML": "HookForge", "rishii-SDE": "HookForge" };

const LIB_FOR: Record<string, { keyword: string; keywords: string[]; category: "AI/ML" | "SDE" }> = {
  "anni-AIML": { keyword: "Voice AI", keywords: ["Voice AI"], category: "AI/ML" },
  "anni-SDE": { keyword: "Real-Time Streaming", keywords: ["Real-Time Streaming", "WebRTC"], category: "SDE" },
};

const proj = (over: Partial<Project> & { name: string }): Project => ({
  projectId: `prj_${over.name}`, description: "", techStack: "", context: "", category: "AI/ML", keywords: [], createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z", ...over,
});

describe("the six approved fixed templates", () => {
  it("there are exactly six: AI/ML and SDE for each of the three members", () => {
    expect(FIXED_EMAIL_TEMPLATES.map((t) => `${t.memberId}-${t.category}`).sort()).toEqual(["anni-AIML", "anni-SDE", "lukky-AIML", "lukky-SDE", "rishii-AIML", "rishii-SDE"]);
    expect(Object.keys(APPROVED).sort()).toEqual(FIXED_EMAIL_TEMPLATES.map((t) => `${t.memberId}-${t.category}`).sort());
  });

  for (const [key, e] of Object.entries(APPROVED)) {
    describe(key, () => {
      it("no keyword: the approved text exactly, with only recipient, company, role and the company detail filled in", () => {
        const out = composeFixedEmail(base(e));
        expect(out.body).toBe(expectedBody(e));
        expect(out.subject).toBe(`Application for ${e.subjectRole} at Acme Labs`);
        expect(out.projectSource).toBe("fixed");
        expect(out.matchStatus).toBe("no-keyword");
        expect(out.templateId).toBe(`${key}-v1`);
        expect(validateFixedEmail(out.body, e.member, "Acme Labs")).toEqual([]);
      });

      it("the same text when the keyword matches nothing, or the member has no saved projects (or none at all)", () => {
        const noMatch = composeFixedEmail(base(e, { projectKeyword: "Quantum Computing", library: [proj({ name: "Garden Bot", keywords: ["Hydroponics"], description: "Waters plants." })] }));
        expect(noMatch.body).toBe(expectedBody(e));
        expect(noMatch.projectSource).toBe("fixed");
        expect(noMatch.matchStatus).toBe("no-match");
        for (const library of [[], null, undefined] as const) {
          const empty = composeFixedEmail(base(e, { projectKeyword: "RAG", ...(library === undefined ? {} : { library }) }));
          expect(empty.body).toBe(expectedBody(e));
          expect(empty.projectSource).toBe("fixed");
          expect(empty.matchStatus).toBe("no-projects");
        }
      });

      it("a blank or whitespace keyword is no keyword (the library is not consulted)", () => {
        for (const projectKeyword of ["", "   ", undefined]) {
          const out = composeFixedEmail(base(e, { ...(projectKeyword === undefined ? {} : { projectKeyword }), library: [proj({ name: "RAG Bot", keywords: ["RAG"], description: "Answers questions." })] }));
          expect(out.body).toBe(expectedBody(e));
          expect(out.matchStatus).toBe("no-keyword");
        }
      });

      it("one matching library project: its saved Description verbatim + the template's OWN supporting project; every other line byte-identical", () => {
        // Aniket uses the purpose matcher (a clear purpose + the right category); everyone else the keyword matcher.
        const lib = LIB_FOR[key] ?? { keyword: "RAG", keywords: ["RAG", "LLM"], category: "AI/ML" as const };
        const library = [
          proj({ name: "RAG Desk", category: lib.category, keywords: lib.keywords, description: "Answers support questions over company documents.", techStack: "Zig, Pulumi", context: "I wrote the shader step. Retrieval quality was checked by hand." }),
          proj({ name: "Garden Bot", keywords: ["Hydroponics"], description: "Waters plants." }),
        ];
        const out = composeFixedEmail(base(e, { projectKeyword: lib.keyword, library }));
        expect(out.projectSource).toBe("library");
        expect(out.projects).toEqual(["RAG Desk", FIXED_SECOND[key]]);
        expect(out.body).toBe(expectedBody(e, ["RAG Desk: Answers support questions over company documents.", e.projects[1]]));
        // the approved FIRST project is replaced; the approved supporting one stays; the unrelated saved project is not forced in
        expect(out.body).not.toContain(e.projects[0]);
        expect(out.body).toContain(e.projects[1]);
        expect(out.body).not.toContain("Garden Bot");
        // no TechStack, no Context
        expect(out.body).not.toMatch(/Zig|Pulumi|shader step|Built with/);
        expect(out.subject).toBe(`Application for ${e.subjectRole} at Acme Labs`);
      });
    });
  }
});

describe("template choice follows the role (the same test that picks the AI/ML resume)", () => {
  it("AI/ML roles get the AI/ML template, everything else the SDE template", () => {
    for (const r of ["Machine Learning Engineer", "AI Engineer", "Applied AI Engineer", "LLM Engineer", "Computer Vision Engineer", "NLP Engineer", "Agentic AI Developer"]) expect(categoryForRole(r), r).toBe("AIML");
    for (const r of ["Backend Engineer", "Software Engineer", "Frontend Developer", "Full Stack Developer", "Site Reliability Engineer", "Data Engineer", "SDE Intern", "Platform Engineer"]) expect(categoryForRole(r), r).toBe("SDE");
    expect(categoryForRole(undefined)).toBe("SDE");
    expect(categoryForRole("")).toBe("SDE");
  });

  it("each member gets their OWN template for the same role: names, links and projects never cross", () => {
    for (const role of ["Machine Learning Engineer", "Backend Engineer"]) {
      for (const m of MEMBERS) {
        const body = composeFixedEmail({ memberId: m.id, company: "Acme Labs", recipientName: "Priya Nair", jobTitle: role }).body;
        expect(body).toContain(m.fullName);
        expect(body).toContain(m.linkedinUrl);
        expect(body).toContain(m.githubUrl);
        for (const o of MEMBERS.filter((x) => x.id !== m.id)) for (const v of [o.fullName, o.linkedinUrl, o.githubUrl]) expect(body).not.toContain(v);
      }
    }
  });
});

describe("recipient, company, role and company-specific personalisation", () => {
  const e = APPROVED["anni-SDE"];
  it("greets by first name, or 'Hi Hiring Team,' when no real person is known", () => {
    expect(composeFixedEmail(base(e)).body.startsWith("Hi Priya,\n\n")).toBe(true);
    for (const recipientName of [undefined, "", "Talent Acquisition", "HR Team", "careers"]) expect(composeFixedEmail(base(e, { recipientName })).body.startsWith("Hi Hiring Team,\n\n")).toBe(true);
  });

  it("the subject names the role and the company; a trailing Intern becomes Internship; no title uses the template's role", () => {
    expect(composeFixedEmail(base(e, { jobTitle: "Data Analyst Intern", internship: true })).subject).toBe("Application for Data Analyst Internship at Acme Labs");
    expect(composeFixedEmail(base(e, { jobTitle: "Backend Engineer - Remote (India)" })).subject).toBe("Application for Backend Engineer at Acme Labs");
    expect(composeFixedEmail(base(e, { jobTitle: "Machine Learning", internship: true })).subject).toBe("Application for Machine Learning Internship at Acme Labs");
    expect(composeFixedEmail(base(e, { jobTitle: undefined })).subject).toBe("Application for Software Engineer / Backend Engineer Position at Acme Labs");
    // Lakshya's SDE template also names the role in its opening sentence
    const l = composeFixedEmail({ memberId: "lukky", company: "Acme Labs", jobTitle: "Backend Engineer", recipientName: "Priya" });
    expect(l.body).toContain("express my interest in the Backend Engineer opportunity at Acme Labs.");
  });

  it("the company detail comes only from verified company text; with none it is a neutral, claim-free phrase", () => {
    expect(companyDetail("Acme Labs", CTX)).toBe("its work as a payments company serving online marketplaces");
    expect(companyDetail("Magic Hour AI", "Magic Hour is an AI video creation platform.")).toBe("its work as an AI video creation platform");
    expect(companyDetail("Acme Labs", "Acme Labs builds payment tools for marketplaces.")).toBe("the way Acme Labs builds payment tools for marketplaces");
    expect(companyDetail("Acme Labs", "We ship fast and care about customers.")).toBe("its work (We ship fast and care about customers)");
    expect(companyDetail("Acme Labs", "Another Company is a rival that does things.")).toBe("its work (Another Company is a rival that does things)");
    expect(companyDetail("Acme Labs", undefined)).toBe("the work your team is doing");
    expect(companyDetail("Acme Labs", "")).toBe("the work your team is doing");
    const none = composeFixedEmail({ memberId: "rishii", company: "Acme Labs", jobTitle: "Backend Developer", recipientName: "Priya" });
    expect(none.body).toContain("I came across Acme Labs and was interested in the work your team is doing.");
  });

  it("a company-specific detail appears once and the company is named", () => {
    const out = composeFixedEmail(base(e));
    expect(out.body.match(/payments company serving online marketplaces/g)).toHaveLength(1);
    expect(out.body).toContain("Acme Labs");
  });

  it("a name like '$&' or '{role}' is inserted literally and cannot break the template", () => {
    const out = composeFixedEmail({ memberId: "lukky", company: "Acme $& {role} Labs", jobTitle: "Backend Engineer", recipientName: "Priya" });
    expect(out.body).toContain("opportunity at Acme $& {role} Labs.");
  });
});

describe("the matched project: the saved Description VERBATIM, the supporting project from the fixed template", () => {
  const WOW = proj({
    name: "WOW Ai", keywords: ["Voice AI", "Conversational AI", "FastAPI"], description: "A self-hosted multilingual AI voice assistant",
    techStack: "Python, FastAPI, PyTorch, Flutter", context: "Designed and developed WOW AI.\n\nThe backend passed 532 PostgreSQL-backed tests.",
  });
  const lib = (...p: Project[]) => ({ projectKeyword: "Voice AI", library: p });

  it("Aniket AI/ML: WOW Ai (its Description exactly as saved) + the existing LocoPilot", () => {
    const e = APPROVED["anni-AIML"];
    const out = composeFixedEmail(base(e, lib(WOW)));
    expect(out.body).toBe(expectedBody(e, ["WOW Ai: A self-hosted multilingual AI voice assistant", e.projects[1]]));
    expect(out.projects).toEqual(["WOW Ai", "LocoPilot"]);
    expect(out.matchStatus).toBe("primary-only");
    expect(out.body).not.toContain("DeepLens");
  });

  it("Aniket SDE: an AI/ML project (WOW Ai) never replaces EdgeFlow or JobSync because of FastAPI, PostgreSQL or a backend keyword", () => {
    const e = APPROVED["anni-SDE"];
    for (const projectKeyword of ["FastAPI", "PostgreSQL", "Backend Engineering", "Python, FastAPI, PostgreSQL, Docker", "Voice AI"]) {
      const out = composeFixedEmail(base(e, { projectKeyword, library: [WOW] }));
      expect(out.body, projectKeyword).toBe(expectedBody(e));
      expect(out.projects).toEqual(["EdgeFlow", "JobSync"]);
    }
  });

  it("the Description is not rewritten, shortened, extended or punctuated; TechStack and Context are never appended", () => {
    const e = APPROVED["rishii-AIML"];
    const out = composeFixedEmail(base(e, lib(WOW)));
    expect(out.body).toContain("\n\nWOW Ai: A self-hosted multilingual AI voice assistant\n\n"); // no added period, nothing after it
    for (const never of ["Python, FastAPI, PyTorch", "Built with", "532", "Designed and developed", "PostgreSQL-backed"]) expect(out.body, never).not.toContain(never);
    const odd = proj({ name: "Odd", keywords: ["Voice AI"], description: "  First part.\nSecond   part ends with no period  " });
    expect(renderProject(odd)).toBe("Odd: First part. Second   part ends with no period");
    expect(renderProject(proj({ name: "Done", keywords: [], description: "Ends with a period." }))).toBe("Done: Ends with a period.");
  });

  it("every word of the project line is the saved name or the saved Description", () => {
    const text = renderProject(WOW)!;
    expect(text).toBe(`${WOW.name}: ${WOW.description}`);
  });

  it("two matching library projects: both are used (the existing selection) and no fixed project remains", () => {
    const e = APPROVED["rishii-AIML"];
    const out = composeFixedEmail(base(e, lib(
      proj({ name: "Voice Desk", keywords: ["Voice AI"], description: "A phone agent." }),
      proj({ name: "Call Notes", keywords: ["Voice AI", "Speech"], description: "Summarises calls." }),
    )));
    expect(out.projects).toHaveLength(2);
    expect(new Set(out.projects).size).toBe(2);
    expect(out.matchStatus).toBe("matched");
    expect(out.body).toContain("\n\nVoice Desk: A phone agent.");
    expect(out.body).toContain("\n\nCall Notes: Summarises calls.");
    for (const f of e.projects) expect(out.body).not.toContain(f);
  });

  it("a matched project with no saved Description keeps the approved projects (nothing may be made up)", () => {
    const e = APPROVED["rishii-AIML"];
    const out = composeFixedEmail(base(e, lib(proj({ name: "Voice Desk", keywords: ["Voice AI"], techStack: "Python", context: "Has lots of context." }))));
    expect(out.body).toBe(expectedBody(e));
    expect(out.projectSource).toBe("fixed");
    expect(out.keptFixedBecause).toMatch(/no saved Description/);
  });

  it("a second matching project without a Description is skipped; the template's supporting project stays (never dropped, never invented)", () => {
    const e = APPROVED["rishii-AIML"];
    const out = composeFixedEmail(base(e, lib(proj({ name: "Voice Desk", keywords: ["Voice AI", "Agentic AI"], description: "A phone agent." }), proj({ name: "Agent Core", keywords: ["Agentic AI"] }))));
    expect(out.projects).toEqual(["Voice Desk", "HookForge"]);
    expect(out.body).toBe(expectedBody(e, ["Voice Desk: A phone agent.", e.projects[1]]));
    expect(out.body).not.toContain("Agent Core");
  });

  it("a saved project with the same name as the template's supporting project is not shown twice: the other approved project stays", () => {
    const e = APPROVED["anni-AIML"];
    // A saved copy of an approved project is ignored by the purpose matcher: the approved text stays (Aniket's library must not duplicate the template).
    const out = composeFixedEmail(base(e, { projectKeyword: "Agents", library: [proj({ name: "LocoPilot", keywords: ["Agents"], description: "My own summary of it." })] }));
    expect(out.body).toBe(expectedBody(e));
    expect(out.projects).toEqual(["DeepLens", "LocoPilot"]);
  });

  it("saved text that would break the draft rules (a placeholder-like '[Name]') never ships: the approved projects are used", () => {
    const e = APPROVED["rishii-AIML"];
    const out = composeFixedEmail(base(e, lib(proj({ name: "Voice Desk", keywords: ["Voice AI"], description: "Calls [Company Name] customers." }))));
    expect(out.body).toBe(expectedBody(e));
    expect(out.keptFixedBecause).toMatch(/failed the draft checks/);
  });

  it("another member's name or link inside saved text is rejected the same way", () => {
    const e = APPROVED["rishii-AIML"];
    const out = composeFixedEmail(base(e, lib(proj({ name: "Voice Desk", keywords: ["Voice AI"], description: "Pair-built with Aniket Raj." }))));
    expect(out.body).toBe(expectedBody(e));
  });

  it("the matcher decides: keyword aliases and related terms match, an unrelated library does not", () => {
    const e = APPROVED["rishii-AIML"];
    const rag = proj({ name: "Doc Chat", keywords: ["Retrieval Augmented Generation"], description: "Chat over documents." });
    expect(composeFixedEmail(base(e, { projectKeyword: "RAG", library: [rag] })).projects[0]).toBe("Doc Chat");
    expect(composeFixedEmail(base(e, { projectKeyword: "Embroidery", library: [rag] })).projectSource).toBe("fixed");
  });

  it("fallbacks are the untouched approved template: no keyword, no match, empty library, unavailable library", () => {
    const e = APPROVED["anni-AIML"];
    const fixed = expectedBody(e);
    expect(composeFixedEmail(base(e, { library: [WOW] })).body).toBe(fixed);
    expect(composeFixedEmail(base(e, { projectKeyword: "Quantum Computing", library: [WOW] })).body).toBe(fixed);
    expect(composeFixedEmail(base(e, { projectKeyword: "Voice AI", library: [] })).body).toBe(fixed);
    expect(composeFixedEmail(base(e, { projectKeyword: "Voice AI", library: null })).body).toBe(fixed);
    expect(composeFixedEmail(base(e, { projectKeyword: "Voice AI" })).body).toBe(fixed);
  });

  it("only the project section changes: everything outside it is identical to the approved template for every template", () => {
    for (const e of Object.values(APPROVED)) {
      const out = composeFixedEmail(base(e, lib(WOW)));
      const strip = (b: string, labels: string[]) => b.split("\n\n").filter((x) => !labels.some((l) => x.startsWith(l))).join("\n\n");
      expect(strip(out.body, ["WOW Ai: ", e.projects[0].split(": ")[0] + ": "])).toBe(strip(expectedBody(e), [e.projects[0].split(": ")[0] + ": "]));
    }
  });
});

describe("validateFixedEmail", () => {
  it("flags unresolved placeholders, ellipses, a missing company and another member's identity", () => {
    expect(validateFixedEmail("Hello {company}", "anni", "Acme")).toContain("unresolved placeholder");
    expect(validateFixedEmail("Hi [Recipient Name], Acme", "anni", "Acme")).toContain("unresolved placeholder");
    expect(validateFixedEmail("GitHub: [GitHub URL] Acme", "anni", "Acme")).toContain("unresolved placeholder");
    expect(validateFixedEmail("Acme…", "anni", "Acme")).toContain("ellipsis / truncation");
    expect(validateFixedEmail("Hello", "anni", "Acme")).toContain("company not mentioned");
    expect(validateFixedEmail("Acme by Lakshya Singh", "anni", "Acme")).toContain("another member's identity (lukky)");
    expect(validateFixedEmail("Acme by Aniket Raj", "anni", "Acme")).toEqual([]);
  });
});

describe("draft-time content is separate from the send-time gate", () => {
  it("sending stays disabled, and the unchanged strict send-time check does not accept the approved templates (they are drafts only)", async () => {
    const { SENDING_ENABLED } = await import("@/lib/outreach/types");
    const { checkDraft } = await import("@/lib/outreach/draft-check");
    expect(SENDING_ENABLED).toBe(false);
    const out = composeFixedEmail({ memberId: "anni", company: "Acme Labs", recipientName: "Priya Nair", jobTitle: "Backend Engineer" });
    const check = checkDraft({ to: "priya@acme.example", subject: out.subject, body: out.body, attachments: [] } as never, { member: "anni", recipientEmail: "priya@acme.example", personName: "Priya Nair", companyName: "Acme Labs", applyRole: "Backend Engineer" });
    expect(check.ok).toBe(false);
  });
});
