/**
 * The Project Library: each member's own projects (Profile -> My Projects). Pure types and limits, safe to import in the browser.
 * Nothing in a project is ever generated: every field is what the member typed.
 */
export const PROJECT_CATEGORIES = ["AI/ML", "SDE"] as const;
export type ProjectCategory = (typeof PROJECT_CATEGORIES)[number];

/** Projects kept per member (enforced on the server; the UI mirrors it). There is no minimum. */
export const MAX_PROJECTS = 30;
export const MAX_PROJECT_KEYWORDS = 15;
export const PROJECT_NAME_MAX = 120;
export const PROJECT_DESCRIPTION_MAX = 500;
export const PROJECT_TECH_STACK_MAX = 300;
export const PROJECT_CONTEXT_MAX = 3000;
export const PROJECT_KEYWORD_ITEM_MAX = 40;

export interface Project {
  projectId: string;
  name: string;
  /** Short description (one or two sentences). */
  description: string;
  /** Free text, e.g. "Next.js, FastAPI, PostgreSQL". */
  techStack: string;
  /** Detailed context: what was built, how, and what the member did. */
  context: string;
  category: ProjectCategory;
  /** Free-text keywords the member chose, e.g. ["Voice AI", "RAG"]. Matched against a connection's Project Keywords. */
  keywords: string[];
  createdAt: string;
  updatedAt: string;
}

export const isProjectCategory = (v: unknown): v is ProjectCategory => typeof v === "string" && (PROJECT_CATEGORIES as readonly string[]).includes(v);
