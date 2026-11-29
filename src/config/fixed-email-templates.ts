import type { MemberId } from "./members";

/**
 * The six APPROVED fixed outreach templates (one per member and category: AI/ML or SDE). The wording below is the approved text and is
 * never rewritten: a draft fills in only the recipient, the company, the target role and one company-specific detail, and - when a
 * Connection has Project Keywords that match the member's own Project Library - replaces ONLY the FIRST project of `projects` with the saved
 * project (its Description verbatim). The second project of `projects` is the template's supporting project and stays unless two library
 * projects match.
 *
 * Placeholders: {company}, {role}, {detail} (a company-specific noun phrase: "its work as ...", never invented).
 * To change the approved wording, edit it here and bump `version`.
 */
export type TemplateCategory = "AIML" | "SDE";

export interface FixedProject {
  /** Heading as printed in the email, e.g. "CodeScout – AI Codebase Assistant". */
  label: string;
  /** The approved description (everything after "Label:"). */
  text: string;
}

export interface FixedEmailTemplate {
  memberId: MemberId;
  category: TemplateCategory;
  version: number;
  /** Used in the subject / opening only when the connection has no specific job title. */
  defaultRole: string;
  /** Paragraphs between the greeting and the project section. */
  intro: readonly string[];
  /** The line that introduces the projects (kept as-is when the projects are replaced). */
  projectLead: string;
  /** The fixed projects. These are the section a keyword match may replace. */
  projects: readonly FixedProject[];
  /** Paragraphs after the project section (company-specific line, resume line, ...). */
  outro: readonly string[];
  /** Sign-off lines, starting with "Best,"/"Best regards,". */
  signature: readonly string[];
}

/**
 * Rishi's contact lines and Lakshya's GitNexus PR reference are part of their approved signatures. The GitNexus line always names PR #4126; its
 * hyperlink is added only once the VERIFIED URL is provided (never guessed), so it is null for now.
 */
export const GITNEXUS_PR_URL: string | null = null;

const ANIKET_GITHUB = "https://github.com/iamankoo";
const ANIKET_LINKEDIN = "https://www.linkedin.com/in/raj-aniket/";
const LAKSHYA_GITHUB = "https://github.com/lukkydiwan";
const LAKSHYA_LINKEDIN = "https://www.linkedin.com/in/lakshya-singh-243510302/";
const RISHI_GITHUB = "https://github.com/Rishi-Ra-1j";
const RISHI_LINKEDIN = "https://www.linkedin.com/in/rishi-raj-8bb5a8366/";

export const FIXED_EMAIL_TEMPLATES: readonly FixedEmailTemplate[] = [
  {
    memberId: "anni", category: "AIML", version: 1, defaultRole: "AI Engineering / Applied AI Position",
    intro: [
      "I'm Aniket Raj, a Computer Science undergraduate specializing in AI and Data Science at IIIT Manipur. My interests lie in applied AI, building multi-agent systems, and developing practical LLM-powered applications.",
      "During my internship at Codec Technologies as an Artificial Intelligence Intern, I built AI-powered features using LLMs, prompt engineering, and OpenAI/Gemini APIs. I also developed retrieval pipelines involving chunking, indexing, and embeddings for context-aware query resolution, helping automate reporting and reduce manual effort by 60%.",
    ],
    projectLead: "Some of my projects that align with your company's work include:",
    projects: [
      { label: "DeepLens", text: "Architected an enterprise multi-agent RAG platform with routing, retrieval, reasoning, and response-generation agents. Built an asynchronous FastAPI backend with hybrid semantic search using ChromaDB and FAISS, alongside a React and TypeScript interface supporting citations, session memory, and multiple LLM providers." },
      { label: "LocoPilot", text: "Engineered an autonomous multi-agent AI software engineer that converts natural-language requirements into code. Integrated LangGraph, MCP servers, GitHub APIs, and persistent memory to support code generation, self-healing workflows, and automated PR generation." },
    ],
    outro: [
      "I've also solved 650+ DSA problems on CodeChef, achieving a peak rating of 1800 (4-star). This has helped me develop strong problem-solving skills. I ranked 88th in Bajaj HackRx 2025 among approximately 10,000 teams and cleared the initial rounds of the Smart India Hackathon twice. Alongside my AI/ML experience, I also have strong backend engineering skills and experience building reliable APIs and backend systems.",
      "I was particularly interested in {company} because of {detail}. I'd love to explore an AI Engineering or Applied AI opportunity with your team.",
      "I've attached my AI-focused resume for your consideration. Would you be open to a brief conversation about potential opportunities?",
    ],
    signature: ["Best,", "Aniket Raj", `GitHub: ${ANIKET_GITHUB}`, `LinkedIn: ${ANIKET_LINKEDIN}`],
  },
  {
    memberId: "anni", category: "SDE", version: 1, defaultRole: "Software Engineer / Backend Engineer Position",
    intro: [
      "I'm Aniket Raj, a Computer Science undergraduate specializing in AI and Data Science at IIIT Manipur. I enjoy building reliable software systems, designing backend architectures, and solving practical engineering problems.",
      "I have experience working with C++, Python, JavaScript, TypeScript, Node.js, FastAPI, PostgreSQL, Redis, Docker, and asynchronous processing systems.",
    ],
    projectLead: "Some of my projects that align with your company's work include:",
    projects: [
      { label: "EdgeFlow", text: "Built a C++20 API gateway, service-discovery, and load-balancing system using asynchronous networking with Boost.Asio and Boost.Beast. It includes a PostgreSQL-backed service registry, TCP/HTTP health checks, reverse-proxy request forwarding, and health-aware routing to manage backend service instances." },
      { label: "JobSync", text: "Developed a job-search and personalized outreach automation platform that researches companies, identifies relevant opportunities, selects role-specific resumes, and generates personalized Gmail drafts. Integrated company research, profile data, resume mapping, and outreach workflows to streamline the job application process while keeping email sending under manual control." },
    ],
    outro: [
      "I've solved 650+ DSA problems on CodeChef, achieving a peak rating of 1800 (4-star), which has strengthened my problem-solving abilities. I ranked 88th in Bajaj HackRx 2025 among approximately 10,000 teams and cleared the initial rounds of the Smart India Hackathon twice. Alongside my backend engineering experience, I also have experience building AI/ML applications, working with LLMs, RAG pipelines, and multi-agent systems.",
      "I was particularly interested in {company} because of {detail}, and I'd love to explore how I could contribute to your engineering team.",
      "I've attached my SDE-focused resume for your consideration. Would you be open to a brief conversation about potential opportunities?",
    ],
    signature: ["Best,", "Aniket Raj", `GitHub: ${ANIKET_GITHUB}`, `LinkedIn: ${ANIKET_LINKEDIN}`],
  },
  {
    memberId: "lukky", category: "AIML", version: 1, defaultRole: "AI Engineering / Applied AI Internship",
    intro: [
      "I'm Lakshya Singh, a Computer Science student specializing in AI and Data Science at IIIT Manipur. My interests lie in applied AI, building intelligent systems, and developing practical AI-powered applications.",
      "I recently contributed to GitNexus, a project by Akon Labs (YC S26), by submitting an open-source PR that removed a duplicate COBOL parser test while preserving regression coverage. I verified the change locally with 227 focused tests.",
    ],
    projectLead: "Some of my projects that align with your company's work include:",
    projects: [
      { label: "DarwixAI", text: "Built a voice agent using FastAPI and ChromaDB to retrieve relevant loan-policy passages during calls and maintain context for follow-up questions." },
      { label: "KodEx", text: "Developed a software engineering agent using LangGraph and FastAPI that retrieves repository context and validates code changes through automated tests in isolated Docker workspaces." },
    ],
    outro: [
      "I enjoy building AI systems that connect retrieval, agent workflows, and reliable software infrastructure. I came across {company} and was particularly interested in {detail}. I'd love to explore an AI Engineering or Applied AI internship with your team.",
      "I've attached my AI-focused resume for your consideration and would be happy to share further details about my work. Would you be open to a brief conversation about potential opportunities?",
    ],
    signature: ["Best,", "Lakshya Singh", `GitHub: ${LAKSHYA_GITHUB}`, `LinkedIn: ${LAKSHYA_LINKEDIN}`, `GitNexus PR #4126${GITNEXUS_PR_URL ? `: ${GITNEXUS_PR_URL}` : ""}`],
  },
  {
    memberId: "lukky", category: "SDE", version: 1, defaultRole: "Software Engineer",
    intro: [
      "I’m Lakshya Singh, a Computer Science undergraduate specializing in Artificial Intelligence and Data Science at IIIT Manipur. I’m reaching out to express my interest in the {role} opportunity at {company}.",
      "I have experience working with C++, JavaScript, TypeScript, Python, Node.js, Express.js, FastAPI, PostgreSQL, Redis, Docker, and asynchronous processing systems.",
      "I also contribute to open-source projects. Recently, I contributed to GitNexus, a project by Akon Labs (YC S26), through PR #4126. I removed a duplicate COBOL parser test while preserving regression coverage, and verified the change locally with 227 focused tests.",
    ],
    projectLead: "Some of my projects relevant to software engineering include:",
    projects: [
      { label: "Load GO — C++ API Gateway, Service Discovery & Load Balancer", text: "I built a backend traffic-management system using C++ with TCP/HTTP, PostgreSQL, Redis, and Docker. It brings together service discovery, health-aware routing, request forwarding, and load balancing, with strategies such as Round Robin, Least Connections, Weighted Routing, and Consistent Hashing. The design also focuses on operational reliability through connection management, timeouts, retries, and circuit-breaker-style failure handling." },
      { label: "QueueSaathi", text: "A clinic queue-management system that uses Redis to coordinate concurrent bookings and Socket.IO to keep the staff dashboard synchronized in real time." },
    ],
    outro: [
      "I enjoy building reliable backend systems, working with databases and distributed components, and solving practical engineering problems. I was particularly interested in {detail}, and I’d value the opportunity to discuss how I could contribute to your team.",
      "Would you be available for a brief conversation?",
    ],
    signature: ["Best regards,", "Lakshya Singh", "Computer Science and Engineering (AI & DS), IIIT Manipur", `GitHub: ${LAKSHYA_GITHUB} | LinkedIn: ${LAKSHYA_LINKEDIN}`],
  },
  {
    memberId: "rishii", category: "AIML", version: 1, defaultRole: "AI/ML Engineer",
    intro: [
      "I am Rishi Raj, a Computer Science undergraduate specializing in AI and Data Science at IIIT Manipur, graduating in June 2027. My interests lie in applied AI, machine learning, and building practical AI-powered systems.",
      "I have experience working with Python, FastAPI, PostgreSQL, pgvector, RAG, vector search, reranking, LLM agents, and MCP. I enjoy developing AI capabilities that solve practical engineering problems.",
    ],
    projectLead: "Some of my projects that align with your company's work include:",
    projects: [
      { label: "CodeScout – AI Codebase Assistant", text: "Built a repository-aware RAG pipeline combining code-aware chunking, hybrid full-text and vector retrieval, and reranking, improving Hit@5 from 60% to 82% on a 50-question evaluation set. Also implemented an agent execution loop with six tools for code analysis and debugging tasks." },
      { label: "HookForge", text: "Developed a webhook debugging platform integrating Gemini API with Redis and BullMQ workers to process AI-powered payload explanations asynchronously, keeping webhook acknowledgements under 50 ms." },
    ],
    outro: [
      "I enjoy solving engineering problems and building reliable systems that combine backend infrastructure with practical AI capabilities. I am an ICPC Asia West Regionalist and Codeforces Specialist, reflecting my analytical and problem-solving skills.",
      "I came across {company} and was interested in {detail}. I would be excited to contribute as an AI/ML Engineer, Applied AI Engineer, or Machine Learning Engineer.",
      "I've attached my resume for your consideration. Would you be available for a brief conversation about potential opportunities?",
    ],
    signature: ["Best regards,", "Rishi Raj", "B.Tech CSE (AI & Data Science), IIIT Manipur", "Email: happy.rishi2004@gmail.com", "Phone: +91 93046 31935", `LinkedIn: ${RISHI_LINKEDIN}`, `GitHub: ${RISHI_GITHUB}`],
  },
  {
    memberId: "rishii", category: "SDE", version: 1, defaultRole: "Software Engineer",
    intro: [
      "I am Rishi Raj, a Computer Science undergraduate specializing in AI and Data Science at IIIT Manipur, graduating in June 2027. My primary interests lie in backend engineering, software development, and building reliable, scalable applications.",
      "I have experience working with C++, JavaScript, TypeScript, Python, Node.js, Express.js, FastAPI, PostgreSQL, Redis, Docker, and asynchronous processing systems.",
    ],
    projectLead: "Some of my projects that align with your company's work include:",
    projects: [
      { label: "UnityFund", text: "Built a full-stack crowdfunding platform using React, TypeScript, Node.js, Express.js, and PostgreSQL. Implemented reliable donation workflows using PostgreSQL transactions, row-level locking, and idempotency keys to prevent duplicate transactions under concurrent requests. Also developed scheduled background jobs and integration tests for authentication, donations, and concurrent requests." },
      { label: "HookForge", text: "Developed a webhook debugging platform using Node.js, PostgreSQL, Redis, and BullMQ, featuring persistent request capture, real-time updates, background workers, and automated retries. Containerized the services using Docker Compose." },
    ],
    outro: [
      "I have strong foundations in Data Structures and Algorithms, Object-Oriented Programming, DBMS, and software engineering. I am an ICPC Asia West Regionalist and Codeforces Specialist, with 1,100+ problems solved on Codeforces.",
      "I came across {company} and was interested in {detail}. I would be excited to contribute as a Software Engineer or Backend Developer.",
      "I've attached my resume for your consideration. Would you be available for a brief conversation about potential opportunities?",
    ],
    signature: ["Best regards,", "Rishi Raj", "B.Tech CSE (AI & Data Science), IIIT Manipur", "Email: happy.rishi2004@gmail.com", "Phone: +91 93046 31935", `LinkedIn: ${RISHI_LINKEDIN}`, `GitHub: ${RISHI_GITHUB}`],
  },
];

export const fixedTemplateFor = (memberId: MemberId, category: TemplateCategory): FixedEmailTemplate =>
  FIXED_EMAIL_TEMPLATES.find((t) => t.memberId === memberId && t.category === category)!;
