/**
 * Keyword alias groups for matching a connection's Project Keywords with a member's saved project keywords
 * (src/lib/projects/matching.ts). Plain data, so the matching stays deterministic and reviewable; no model is involved.
 *
 *  - `terms`: spellings of the SAME idea ("RAG" = "retrieval augmented generation"). Matching two terms of one group is a synonym match.
 *  - `related`: ids of OTHER groups that are close but not the same ("Voice AI" is related to "speech"). Matching across related groups is a
 *    weaker, "related" match. Relations are symmetric (a link in either direction counts).
 *
 * Terms are written in plain words; they are normalised (lower case, punctuation as spaces, "C++" -> "cpp") before use, so "Full-stack",
 * "full stack" and "FULL STACK" are one term. A term may appear in only ONE group (checked by a unit test). Adding a group never changes
 * which projects an email may claim: aliases only decide which of the member's OWN saved projects are relevant.
 */
export interface AliasGroup {
  id: string;
  terms: readonly string[];
  related?: readonly string[];
}

export const KEYWORD_ALIAS_GROUPS: readonly AliasGroup[] = [
  { id: "voice-ai", terms: ["voice ai", "voice agent", "voice agents", "voice assistant", "voice assistants", "voice bot", "voice bots", "voicebot", "conversational voice"], related: ["speech", "agentic-ai", "llm"] },
  { id: "speech", terms: ["speech", "speech recognition", "speech to text", "text to speech", "asr", "tts", "stt", "whisper"], related: ["voice-ai", "nlp"] },
  { id: "rag", terms: ["rag", "retrieval augmented generation", "retrieval pipeline", "retrieval pipelines"], related: ["llm", "vector-search", "agentic-ai"] },
  { id: "vector-search", terms: ["vector search", "vector database", "vector databases", "vector db", "semantic search", "embedding", "embeddings"], related: ["rag", "nlp"] },
  { id: "agentic-ai", terms: ["agentic ai", "agentic", "ai agent", "ai agents", "agents", "autonomous agents", "multi agent", "multi agent systems", "agent workflows"], related: ["llm", "rag", "voice-ai"] },
  { id: "llm", terms: ["llm", "llms", "large language model", "large language models", "generative ai", "genai", "gen ai", "llm applications", "applied ai"], related: ["rag", "agentic-ai", "prompt-engineering", "nlp"] },
  { id: "prompt-engineering", terms: ["prompt engineering", "prompting", "context engineering"], related: ["llm"] },
  { id: "machine-learning", terms: ["machine learning", "ml", "ai ml", "applied ml", "ml engineering", "ai ml engineering"], related: ["deep-learning", "data-science", "nlp", "computer-vision", "llm"] },
  { id: "deep-learning", terms: ["deep learning", "neural network", "neural networks"], related: ["machine-learning", "computer-vision", "nlp"] },
  { id: "computer-vision", terms: ["computer vision", "cv", "image processing", "image recognition", "opencv"], related: ["deep-learning", "machine-learning"] },
  { id: "nlp", terms: ["nlp", "natural language processing", "text mining"], related: ["llm", "machine-learning", "speech", "vector-search"] },
  { id: "data-science", terms: ["data science", "data scientist", "data analytics", "analytics"], related: ["machine-learning", "data-engineering"] },
  { id: "data-engineering", terms: ["data engineering", "data engineer", "data pipeline", "data pipelines", "etl"], related: ["data-science", "backend"] },
  { id: "backend", terms: ["backend", "back end", "backend engineering", "backend development", "backend developer", "server side"], related: ["api", "databases", "python", "full-stack", "software-engineering"] },
  { id: "api", terms: ["api", "apis", "rest api", "rest apis", "restful api", "api development", "api design", "microservices"], related: ["backend", "full-stack"] },
  { id: "databases", terms: ["database", "databases", "sql", "nosql", "postgresql", "mongodb"], related: ["backend", "data-engineering"] },
  { id: "python", terms: ["python", "python development", "python developer"], related: ["backend", "automation", "machine-learning"] },
  { id: "full-stack", terms: ["full stack", "fullstack", "full stack development", "full stack developer", "mern", "mern stack", "web development", "web application", "web applications"], related: ["frontend", "backend", "react"] },
  { id: "frontend", terms: ["frontend", "front end", "frontend development", "ui development"], related: ["react", "full-stack"] },
  { id: "react", terms: ["react", "reactjs", "react js", "nextjs", "next js"], related: ["frontend", "full-stack"] },
  { id: "mobile", terms: ["mobile", "mobile development", "app development", "flutter", "android", "ios", "react native"], related: ["frontend"] },
  { id: "devops", terms: ["devops", "ci cd", "cloud", "aws", "docker", "deployment"], related: ["backend"] },
  { id: "automation", terms: ["automation", "workflow automation", "scripting", "web scraping", "scraping"], related: ["python", "backend"] },
  { id: "software-engineering", terms: ["software engineering", "software development", "software engineer", "sde", "swe"], related: ["backend", "full-stack", "api"] },
];
