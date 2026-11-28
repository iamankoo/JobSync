import "server-only";
import { MEMBER_IDS, type MemberId } from "@/config/members";
import { splitKeywords } from "@/lib/projects/keywords";
import { isProjectCategory, MAX_PROJECTS, type Project } from "@/lib/projects/types";
import type { ProjectInput } from "@/lib/validation/projects";
import { getSheetsClient } from "./client";
import { DomainError, SheetsError } from "./errors";
import { newId } from "./ids";
import { withWriteLock } from "./lock";
import { rowRange, tableRange, TABS } from "./schema";
import { checkTabHeader, invalidateTableCache, readTable } from "./table";

/**
 * The Project Library (Profile -> My Projects): one row per project in the MemberProjects tab. Every function takes the SESSION member; a
 * project of another member is treated exactly like a missing one (no hint that it exists). The projects are only ever what the member
 * typed; nothing here generates or rewrites project text.
 */
export { MAX_PROJECTS };

interface Row extends Project {
  memberId: MemberId;
  row: number;
}

const PROJECT_ID = /^prj_[A-Za-z0-9-]+$/;

async function readAll(fresh = false): Promise<Row[]> {
  const out: Row[] = [];
  for (const { row, cells } of await readTable("memberProjects", { fresh })) {
    const [projectId, memberId, name, description, techStack, context, category, keywords, createdAt, updatedAt] = cells.map((c) => c.trim());
    // A damaged row is skipped (never shown, never matched), like every other tab.
    if (!PROJECT_ID.test(projectId) || !(MEMBER_IDS as readonly string[]).includes(memberId) || !name || !isProjectCategory(category)) continue;
    out.push({ row, projectId, memberId: memberId as MemberId, name, description, techStack, context, category, keywords: splitKeywords(keywords), createdAt, updatedAt });
  }
  return out;
}

const serialize = (p: Project & { memberId: MemberId }) => [p.projectId, p.memberId, p.name, p.description, p.techStack, p.context, p.category, p.keywords.join(", "), p.createdAt, p.updatedAt];
const toProject = ({ projectId, name, description, techStack, context, category, keywords, createdAt, updatedAt }: Row): Project => ({ projectId, name, description, techStack, context, category, keywords, createdAt, updatedAt });

/** A clear 503 (not a half-write) while the MemberProjects tab does not exist. */
async function requireTab() {
  let problems: string[];
  try {
    problems = await checkTabHeader("memberProjects");
  } catch (err) {
    if (!(err instanceof SheetsError && err.code === "schema_invalid")) throw err;
    problems = ["missing"];
  }
  if (problems.length) throw new DomainError("projects_unavailable", `Projects are not set up yet (the ${TABS.memberProjects.name} tab is missing).`);
}

/** The member's own projects, oldest first; null while the MemberProjects tab does not exist. */
export async function listProjects(memberId: MemberId): Promise<Project[] | null> {
  try {
    return (await readAll()).filter((p) => p.memberId === memberId).sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.row - b.row).map(toProject);
  } catch (err) {
    if (err instanceof SheetsError && err.code === "schema_invalid") return null;
    throw err;
  }
}

export async function addProject(memberId: MemberId, input: ProjectInput, now: Date = new Date()): Promise<Project> {
  await requireTab();
  return withWriteLock(async () => {
    const mine = (await readAll(true)).filter((p) => p.memberId === memberId);
    if (mine.length >= MAX_PROJECTS) throw new DomainError("project_limit", `You can keep at most ${MAX_PROJECTS} projects. Delete one to add another.`);
    const stamp = now.toISOString();
    const project: Project = { projectId: newId("prj"), name: input.name, description: input.description, techStack: input.techStack, context: input.context, category: input.category, keywords: input.keywords, createdAt: stamp, updatedAt: stamp };
    try {
      await getSheetsClient().appendValues(tableRange("memberProjects"), [serialize({ ...project, memberId })]);
    } finally {
      invalidateTableCache("memberProjects");
    }
    return project;
  });
}

async function findOwn(memberId: MemberId, projectId: string): Promise<Row> {
  const hit = (await readAll(true)).find((p) => p.projectId === projectId);
  if (!hit || hit.memberId !== memberId) throw new DomainError("project_not_found", "That project is no longer available.");
  return hit;
}

/** Replaces the editable fields of one of the caller's OWN projects; its id, owner and creation time never change. */
export async function updateProject(memberId: MemberId, projectId: string, input: ProjectInput, now: Date = new Date()): Promise<Project> {
  await requireTab();
  return withWriteLock(async () => {
    const rec = await findOwn(memberId, projectId);
    const next: Row = { ...rec, name: input.name, description: input.description, techStack: input.techStack, context: input.context, category: input.category, keywords: input.keywords, updatedAt: now.toISOString() };
    try {
      await getSheetsClient().updateValues(rowRange("memberProjects", rec.row), [serialize(next)]);
    } finally {
      invalidateTableCache("memberProjects");
    }
    return toProject(next);
  });
}

export async function deleteProject(memberId: MemberId, projectId: string): Promise<{ projectId: string }> {
  await requireTab();
  return withWriteLock(async () => {
    const rec = await findOwn(memberId, projectId);
    try {
      await getSheetsClient().deleteRows(TABS.memberProjects.name, [rec.row]);
    } finally {
      invalidateTableCache("memberProjects");
    }
    return { projectId };
  });
}
