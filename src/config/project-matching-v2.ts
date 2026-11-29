import type { MemberId } from "./members";

/**
 * Purpose-based project matching ("v2"): the deterministic matcher that decides which projects an e-mail shows. It is enabled PER MEMBER; every
 * other member keeps the original keyword matcher (lib/projects/matching.ts) with no change in behaviour.
 *
 * v2 compares what a Connection's keywords MEAN (the purpose domains below) with what each candidate project DOES. Candidates are the member's own
 * saved projects AND the approved fixed-template projects (their profiles are in FIXED_PROJECT_PROFILES). Technology words (Python, FastAPI,
 * PostgreSQL, backend, Docker, ...) are "tech-only": they never qualify a project, they can only add a small supporting bonus.
 */
export const PROJECT_MATCHING_V2_MEMBERS: readonly MemberId[] = ["anni"];
export const usesProjectMatchingV2 = (memberId: MemberId): boolean => PROJECT_MATCHING_V2_MEMBERS.includes(memberId);

/** A library project needs at least one keyword matched at this strength or more on a core purpose (the same keyword, or a synonym) to be considered. */
export const LIBRARY_MIN_EVIDENCE = 85;
/** Approved fixed projects get this head start when compared with a library project: a library project must clearly beat them (ties keep the approved text). */
export const REPLACE_MARGIN = 20;

export interface PurposeDomain {
  id: string;
  /** Synonym clusters: terms in the same cluster mean the same thing (85); different clusters of one domain are only related (70). Normalized phrases. */
  clusters: readonly (readonly string[])[];
  /** Generic purposes (e.g. "machine learning", "LLM"): count at half weight and never qualify a project. */
  broad?: boolean;
  /** Domain/industry context (e.g. healthcare): counts at 0.6 weight and never qualifies a project. */
  secondary?: boolean;
  /** Technology words: never qualify a project; supporting bonus only. */
  techOnly?: boolean;
}

export const PURPOSE_DOMAINS: readonly PurposeDomain[] = [
  {
    id: "voice",
    clusters: [
      ["voice ai", "voice agent", "voice agents", "voice assistant", "voice assistants", "voice bot", "voice bots", "voicebot", "voice automation", "conversational voice", "ai phone assistant", "ai receptionist"],
      ["conversational ai", "chatbot", "chatbots", "conversational commerce"],
      ["speech recognition", "speech to text", "asr", "stt", "whisper", "speech"],
      ["text to speech", "speech synthesis", "tts"],
      ["telephony", "call center", "contact center", "call automation"],
      ["multilingual ai"],
      ["intent classification"],
    ],
  },
  {
    id: "agentic",
    clusters: [
      ["agentic ai", "agentic", "agentic workflow", "agentic workflows", "agentic developer tools", "ai agent", "ai agents", "agents", "autonomous agents", "agent workflows", "agent platform", "agent tools", "agent tooling", "agent sdk", "agent infrastructure", "agent orchestration", "computer use agents", "tool use"],
      ["multi agent", "multi agent systems", "multi agent workflows"],
      ["ai coding agents", "coding agents", "ai software engineer", "autonomous software engineering"],
      ["mcp", "model context protocol"],
      ["langgraph", "langchain"],
      ["agent memory"],
    ],
  },
  {
    id: "retrieval",
    clusters: [
      ["rag", "retrieval augmented generation", "retrieval pipeline", "retrieval pipelines", "enterprise rag", "document retrieval", "knowledge base"],
      ["semantic search", "vector search", "vector database", "vector databases", "embedding", "embeddings"],
      ["deep research", "research agent", "citations"],
    ],
  },
  { id: "document-intelligence", clusters: [["document intelligence", "document processing", "document automation", "document extraction", "document ai", "intelligent document processing", "legal search", "regulatory document intelligence"], ["ocr"]] },
  {
    id: "computer-vision",
    clusters: [["computer vision", "image processing", "image recognition", "opencv", "object detection"], ["deepfake detection", "deepfake", "image forensics"], ["medical imaging", "earth observation", "sar radar intelligence"], ["explainable ai"]],
  },
  {
    id: "automation",
    clusters: [
      ["browser automation", "playwright", "web scraping"],
      ["workflow automation", "business automation", "enterprise workflow automation", "rpa", "crm automation"],
      ["job automation", "job search automation", "outreach automation", "email automation"],
      ["human in the loop"],
    ],
  },
  {
    id: "systems",
    clusters: [
      ["distributed systems", "systems programming", "high performance computing", "low latency", "concurrency", "multithreading", "performance optimization"],
      ["network simulation", "discrete event simulation", "graph algorithms", "network diagnostics"],
      ["load balancing", "api gateway", "service discovery", "reverse proxy"],
      ["cpp"],
    ],
  },
  { id: "realtime", clusters: [["webrtc", "screen sharing", "signaling", "video streaming", "real time streaming", "windows development"], ["real time collaboration", "live collaboration", "real time communication"]] },
  { id: "fullstack", clusters: [["full stack", "fullstack", "full stack engineering", "full stack development", "web application", "web applications"], ["background jobs"], ["dashboard"]] },
  {
    id: "llm",
    broad: true,
    clusters: [["llm", "llms", "large language model", "large language models", "generative ai", "genai", "llm applications", "applied ai", "llm infrastructure", "llm evaluation", "prompt engineering", "ai platform", "ai infrastructure", "ai assistants", "ai evaluation", "enterprise ai", "local llm"]],
  },
  {
    id: "ml",
    broad: true,
    clusters: [["machine learning", "deep learning", "nlp", "natural language processing", "data science", "model evaluation", "ml engineering", "neural networks", "analytics", "data analytics", "decision support", "forecasting", "recommendation systems"]],
  },
  { id: "domain", secondary: true, clusters: [["healthcare", "health ai", "medical", "clinical", "pathology"], ["pharmaceutical", "pharma"], ["compliance"], ["fintech"], ["logistics"]] },
  {
    id: "tech",
    techOnly: true,
    clusters: [
      ["backend", "back end", "backend engineering", "backend development", "backend developer", "server side", "backend integrations", "integrations", "api", "apis", "rest api", "rest apis", "microservices", "sql", "postgresql", "postgres", "mongodb", "mysql", "database", "databases", "data engineering", "data pipeline", "data pipelines", "python", "python backend", "typescript", "typescript backend", "javascript", "nodejs", "node js", "fastapi", "django", "flask", "docker", "kubernetes", "aws", "gcp", "cloud", "react", "nextjs", "next js", "flutter", "websockets", "redis", "software engineering", "software development", "csharp", "developer tooling", "developer tools", "workflow orchestration"],
    ],
  },
];

/** Profiles of the approved fixed-template projects (so a library project is compared with them, not just with nothing). Keywords are what the approved text really covers. */
export interface FixedProjectProfile {
  /** The label printed in the approved template (matched by prefix). */
  label: string;
  category: "AI/ML" | "SDE";
  keywords: readonly string[];
}

export const FIXED_PROJECT_PROFILES: Partial<Record<MemberId, readonly FixedProjectProfile[]>> = {
  anni: [
    { label: "DeepLens", category: "AI/ML", keywords: ["Multi-Agent Systems", "Agentic AI", "AI Agents", "RAG", "Semantic Search", "Vector Search", "Deep Research", "LangGraph", "LLM Applications", "Citations", "Document Retrieval"] },
    { label: "LocoPilot", category: "AI/ML", keywords: ["Agentic AI", "AI Agents", "Multi-Agent Systems", "MCP", "AI Coding Agents", "Autonomous Agents", "Agent Orchestration", "LangGraph", "Autonomous Software Engineering", "RAG", "LLM Applications"] },
    { label: "EdgeFlow", category: "SDE", keywords: ["API Gateway", "Load Balancing", "Service Discovery", "Reverse Proxy", "Distributed Systems", "Systems Programming", "Performance Optimization", "Low Latency", "Concurrency", "C++"] },
    { label: "JobSync", category: "SDE", keywords: ["Job Search Automation", "Outreach Automation", "Workflow Automation", "Email Automation", "Full-Stack", "Web Application", "Dashboard", "Business Automation"] },
  ],
};
