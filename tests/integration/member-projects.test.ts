/**
 * Profile -> My Projects (the Project Library): CRUD, Profile Lock authorisation, member isolation, the 30-project limit, server-side
 * validation and the MemberProjects tab. In-memory sheet only: no production Sheets, Gmail or data.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/auth/session", async (orig) => ({ ...(await orig<typeof import("@/lib/auth/session")>()), getSession: vi.fn() }));

import { getSession } from "@/lib/auth/session";
import { GET as listRoute, POST as createRoute } from "@/app/api/profile/projects/route";
import { DELETE as deleteRoute, PUT as updateRoute } from "@/app/api/profile/projects/[projectId]/route";
import type { MemberId } from "@/config/members";
import { setSheetsClientForTesting } from "@/lib/google-sheets/client";
import { resetMembersCache } from "@/lib/google-sheets/members-service";
import { invalidateTableCache } from "@/lib/google-sheets/table";
import { unlockedProfile } from "@/lib/profile/unlocked";
import { MAX_PROJECTS, type Project } from "@/lib/projects/types";
import { selectProjectsFor } from "@/lib/projects/select";
import { FakeSheets } from "../helpers/fake-sheets";
import { unlockedCookie } from "../helpers/profile-unlock";

let sheets: FakeSheets;
const as = (m: MemberId | null) => vi.mocked(getSession).mockResolvedValue(m ? { memberId: m, expiresAt: 9_999_999_999 } : null);
const cookies = new Map<MemberId, string>();
const cookieFor = async (m: MemberId) => {
  if (!cookies.has(m)) cookies.set(m, await unlockedCookie(m));
  return cookies.get(m)!;
};
const hdr = (cookie?: string) => ({ host: "localhost", origin: "http://localhost", "content-type": "application/json", ...(cookie ? { cookie } : {}) });
const ctx = (projectId: string) => ({ params: Promise.resolve({ projectId }) });

const GOOD = { name: "Voice Agent Platform", description: "A phone agent.", techStack: "Python, FastAPI", context: "Built the call flow and the retrieval layer.", category: "AI/ML", keywords: ["Voice AI", "Agentic AI"] };

const list = async (m: MemberId, unlocked = true) => {
  as(m);
  return listRoute(new Request("http://localhost/api/profile/projects", { headers: unlocked ? { cookie: await cookieFor(m) } : {} }));
};
const mine = async (m: MemberId) => (await (await list(m)).json()).data as Project[];
const add = async (m: MemberId, body: unknown = GOOD, unlocked = true) => {
  as(m);
  return createRoute(new Request("http://localhost/api/profile/projects", { method: "POST", headers: hdr(unlocked ? await cookieFor(m) : undefined), body: JSON.stringify(body) }));
};
const edit = async (m: MemberId, id: string, body: unknown = GOOD, unlocked = true) => {
  as(m);
  return updateRoute(new Request(`http://localhost/api/profile/projects/${id}`, { method: "PUT", headers: hdr(unlocked ? await cookieFor(m) : undefined), body: JSON.stringify(body) }), ctx(id));
};
const remove = async (m: MemberId, id: string, unlocked = true) => {
  as(m);
  return deleteRoute(new Request(`http://localhost/api/profile/projects/${id}`, { method: "DELETE", headers: hdr(unlocked ? await cookieFor(m) : undefined) }), ctx(id));
};
const created = async (m: MemberId, body: unknown = GOOD) => (await (await add(m, body)).json()).data as Project;
const rows = () => sheets.dataRows("MemberProjects");

beforeEach(() => {
  cookies.clear();
  sheets = new FakeSheets().seedMembers();
  setSheetsClientForTesting(sheets);
  resetMembersCache();
  invalidateTableCache();
});
afterEach(() => {
  setSheetsClientForTesting(null);
  vi.mocked(getSession).mockReset();
});

describe("authorisation (Profile Lock)", () => {
  it("rejects every call without a session", async () => {
    as(null);
    expect((await listRoute(new Request("http://localhost/api/profile/projects"))).status).toBe(401);
    expect((await createRoute(new Request("http://localhost/api/profile/projects", { method: "POST", headers: hdr(), body: JSON.stringify(GOOD) }))).status).toBe(401);
    expect(rows()).toHaveLength(0);
  });
  it("rejects every call while the Profile is locked (signed in, but not unlocked)", async () => {
    const p = await created("anni");
    for (const res of [await list("anni", false), await add("anni", GOOD, false), await edit("anni", p.projectId, GOOD, false), await remove("anni", p.projectId, false)]) {
      expect(res.status).toBe(403);
      expect((await res.json()).error.code).toBe("profile_locked");
    }
    expect(rows()).toHaveLength(1);
    expect(rows()[0][2]).toBe("Voice Agent Platform");
  });
  it("one member's unlock never opens another member's library", async () => {
    await created("anni");
    as("lukky");
    const res = await listRoute(new Request("http://localhost/api/profile/projects", { headers: { cookie: await cookieFor("anni") } }));
    expect(res.status).toBe(403); // anni's cookie is not valid for lukky's session
  });
  it("requires a same-origin request for changes", async () => {
    as("anni");
    const res = await createRoute(new Request("http://localhost/api/profile/projects", { method: "POST", headers: { host: "localhost", origin: "https://evil.example", "content-type": "application/json", cookie: await cookieFor("anni") }, body: JSON.stringify(GOOD) }));
    expect(res.status).toBe(403);
    expect(rows()).toHaveLength(0);
  });
});

describe("create, read, update, delete", () => {
  it("starts empty (no minimum number of projects)", async () => {
    expect(await mine("anni")).toEqual([]);
  });
  it("adds a project: one row in MemberProjects tied to the member, keywords comma-separated, ids and timestamps from the server", async () => {
    const res = await add("anni");
    expect(res.status).toBe(201);
    const p = (await res.json()).data as Project;
    expect(p).toMatchObject({ name: "Voice Agent Platform", description: "A phone agent.", techStack: "Python, FastAPI", category: "AI/ML", keywords: ["Voice AI", "Agentic AI"] });
    expect(p.projectId).toMatch(/^prj_/);
    expect(p.createdAt).toBe(p.updatedAt);
    expect(sheets.rows("MemberProjects")[0]).toEqual(["ProjectID", "MemberID", "Name", "Description", "TechStack", "Context", "Category", "Keywords", "CreatedAt", "UpdatedAt"]);
    expect(rows()).toHaveLength(1);
    expect(rows()[0].slice(0, 2)).toEqual([p.projectId, "anni"]);
    expect(rows()[0][7]).toBe("Voice AI, Agentic AI");
    expect(await mine("anni")).toEqual([p]);
  });
  it("accepts only the name as text (everything else optional) and an empty keyword list", async () => {
    const res = await add("anni", { name: "Tiny", category: "SDE" });
    expect(res.status).toBe(201);
    expect((await res.json()).data).toMatchObject({ name: "Tiny", description: "", techStack: "", context: "", keywords: [], category: "SDE" });
  });
  it("accepts keywords typed as one comma-separated string and cleans repeats", async () => {
    const p = await created("anni", { ...GOOD, keywords: "Voice AI, RAG; voice ai ,  Backend Engineering" });
    expect(p.keywords).toEqual(["Voice AI", "RAG", "Backend Engineering"]);
  });
  it("keeps long detailed context and line breaks", async () => {
    const context = `${"Detailed line. ".repeat(100)}\nSecond paragraph.`;
    const p = await created("anni", { ...GOOD, context });
    expect(p.context).toBe(context.trim());
    expect((await mine("anni"))[0].context).toBe(context.trim());
  });
  it("lists oldest first", async () => {
    const a = await created("anni", { ...GOOD, name: "First" });
    await new Promise((r) => setTimeout(r, 5));
    const b = await created("anni", { ...GOOD, name: "Second" });
    expect((await mine("anni")).map((p) => p.projectId)).toEqual([a.projectId, b.projectId]);
  });
  it("edits a project in place: same id, owner and creation time; new values and updated time", async () => {
    const p = await created("anni");
    await new Promise((r) => setTimeout(r, 5));
    const res = await edit("anni", p.projectId, { ...GOOD, name: "Voice Agent v2", category: "SDE", keywords: ["Backend Engineering"] });
    expect(res.status).toBe(200);
    const q = (await res.json()).data as Project;
    expect(q).toMatchObject({ projectId: p.projectId, name: "Voice Agent v2", category: "SDE", keywords: ["Backend Engineering"], createdAt: p.createdAt });
    expect(q.updatedAt > p.updatedAt).toBe(true);
    expect(rows()).toHaveLength(1);
    expect(rows()[0].slice(0, 2)).toEqual([p.projectId, "anni"]);
    expect(await mine("anni")).toEqual([q]);
  });
  it("deletes a project; deleting it again (or an unknown id) is 404", async () => {
    const a = await created("anni", { ...GOOD, name: "Keep" });
    const b = await created("anni", { ...GOOD, name: "Drop" });
    expect((await remove("anni", b.projectId)).status).toBe(200);
    expect((await mine("anni")).map((p) => p.name)).toEqual(["Keep"]);
    expect(rows()).toHaveLength(1);
    const again = await remove("anni", b.projectId);
    expect(again.status).toBe(404);
    expect((await again.json()).error.code).toBe("project_not_found");
    expect((await remove("anni", "prj_unknown")).status).toBe(404);
    expect((await edit("anni", "prj_unknown")).status).toBe(404);
    expect((await mine("anni")).map((p) => p.projectId)).toEqual([a.projectId]);
  });
  it("rejects a malformed id before touching the sheet", async () => {
    expect((await edit("anni", "bad id!")).status).toBe(400);
  });
});

describe("server-side validation (the browser form is only a convenience)", () => {
  const bad = async (body: unknown, field: string) => {
    const res = await add("anni", body);
    expect(res.status).toBe(400);
    const err = (await res.json()).error;
    expect(err.code).toBe("validation_failed");
    expect(JSON.stringify(err)).toContain(field);
    expect(rows()).toHaveLength(0);
  };
  it("requires a name and a valid category", async () => {
    await bad({ ...GOOD, name: "" }, "name");
    await bad({ ...GOOD, name: "   " }, "name");
    await bad({ category: "SDE" }, "name");
    await bad({ ...GOOD, category: "Data" }, "category");
    await bad({ ...GOOD, category: "" }, "category");
    await bad({ name: "X" }, "category");
  });
  it("enforces the length limits", async () => {
    await bad({ ...GOOD, name: "x".repeat(121) }, "name");
    await bad({ ...GOOD, description: "x".repeat(501) }, "description");
    await bad({ ...GOOD, techStack: "x".repeat(301) }, "techStack");
    await bad({ ...GOOD, context: "x".repeat(3001) }, "context");
    await bad({ ...GOOD, keywords: Array.from({ length: 16 }, (_, i) => `kw${i}`) }, "keywords");
    await bad({ ...GOOD, keywords: ["x".repeat(41)] }, "keywords");
  });
  it("allows the exact maximums", async () => {
    const res = await add("anni", { name: "x".repeat(120), description: "x".repeat(500), techStack: "x".repeat(300), context: "x".repeat(3000), category: "SDE", keywords: Array.from({ length: 15 }, (_, i) => `kw${i}`) });
    expect(res.status).toBe(201);
  });
  it("rejects control characters, multi-line names and unknown fields (no owner can be named)", async () => {
    await bad({ ...GOOD, name: "Bad\u0007name" }, "name");
    await bad({ ...GOOD, name: "Two\nlines" }, "name");
    await bad({ ...GOOD, memberId: "lukky" }, "memberId");
    await bad({ ...GOOD, projectId: "prj_x" }, "projectId");
    await bad({ ...GOOD, keywords: [1, 2] }, "keywords");
  });
  it("applies the same rules when editing", async () => {
    const p = await created("anni");
    for (const body of [{ ...GOOD, name: "" }, { ...GOOD, category: "x" }, { ...GOOD, context: "x".repeat(3001) }]) expect((await edit("anni", p.projectId, body)).status).toBe(400);
    expect((await mine("anni"))[0].name).toBe("Voice Agent Platform");
  });
});

describe("member isolation", () => {
  it("each member sees only their own projects", async () => {
    await created("anni", { ...GOOD, name: "Anni's" });
    await created("lukky", { ...GOOD, name: "Lukky's" });
    expect((await mine("anni")).map((p) => p.name)).toEqual(["Anni's"]);
    expect((await mine("lukky")).map((p) => p.name)).toEqual(["Lukky's"]);
    expect(await mine("rishii")).toEqual([]);
    expect(rows().map((r) => r[1]).sort()).toEqual(["anni", "lukky"]);
  });
  it("another member's project answers exactly like a missing one and is never changed", async () => {
    const p = await created("anni");
    const before = JSON.stringify(rows());
    const e = await edit("lukky", p.projectId, { ...GOOD, name: "Hijacked" });
    const d = await remove("lukky", p.projectId);
    expect([e.status, d.status]).toEqual([404, 404]);
    expect((await e.json()).error.code).toBe("project_not_found");
    expect(JSON.stringify(rows())).toBe(before);
    expect((await mine("anni"))[0].name).toBe("Voice Agent Platform");
  });
  it("the matcher input is the member's own library only", async () => {
    await created("anni", { name: "Anni Voice", category: "AI/ML", keywords: ["Voice AI"] });
    await created("lukky", { name: "Lukky Voice", category: "AI/ML", keywords: ["Voice AI"] });
    const forLukky = await selectProjectsFor("lukky", { projectKeyword: "Voice AI" });
    expect(forLukky.primary?.project.name).toBe("Lukky Voice");
    expect(forLukky.supporting).toBeNull();
    expect((await selectProjectsFor("rishii", { projectKeyword: "Voice AI" })).status).toBe("no-projects");
    expect((await selectProjectsFor("anni", {})).status).toBe("no-keyword");
  });
});

describe("the 30-project limit", () => {
  it(`allows ${MAX_PROJECTS} projects and rejects the ${MAX_PROJECTS + 1}st on the server`, async () => {
    for (let i = 1; i <= MAX_PROJECTS; i++) expect((await add("anni", { ...GOOD, name: `Project ${i}` })).status).toBe(201);
    expect(await mine("anni")).toHaveLength(MAX_PROJECTS);
    const extra = await add("anni", { ...GOOD, name: "Project 31" });
    expect(extra.status).toBe(409);
    expect((await extra.json()).error.code).toBe("project_limit");
    expect(await mine("anni")).toHaveLength(MAX_PROJECTS);
    expect(rows()).toHaveLength(MAX_PROJECTS);
  }, 30_000);
  it("is per member and frees up when a project is deleted", async () => {
    for (let i = 1; i <= MAX_PROJECTS; i++) await add("anni", { ...GOOD, name: `P${i}` });
    expect((await add("lukky")).status).toBe(201); // another member's library is separate
    const first = (await mine("anni"))[0];
    expect((await remove("anni", first.projectId)).status).toBe(200);
    expect((await add("anni", { ...GOOD, name: "Replacement" })).status).toBe(201);
    expect((await add("anni", { ...GOOD, name: "One too many" })).status).toBe(409);
  }, 30_000);
  it("editing a full library is still allowed", async () => {
    for (let i = 1; i <= MAX_PROJECTS; i++) await add("anni", { ...GOOD, name: `P${i}` });
    const p = (await mine("anni"))[3];
    expect((await edit("anni", p.projectId, { ...GOOD, name: "Renamed" })).status).toBe(200);
  }, 30_000);
});

describe("the MemberProjects tab", () => {
  it("a missing tab gives a clear 503 and nothing else breaks", async () => {
    sheets.tabs.delete("MemberProjects");
    invalidateTableCache();
    const res = await list("anni");
    expect(res.status).toBe(503);
    expect((await res.json()).error.code).toBe("projects_unavailable");
    expect((await add("anni")).status).toBe(503);
    expect((await edit("anni", "prj_x")).status).toBe(503);
    expect((await remove("anni", "prj_x")).status).toBe(503);
    expect((await unlockedProfile("anni")).projects).toBeNull();
    expect((await selectProjectsFor("anni", { projectKeyword: "RAG" })).status).toBe("no-projects");
  });
  it("the unlocked Profile carries the member's own projects", async () => {
    const p = await created("anni");
    await created("lukky", { ...GOOD, name: "Not anni's" });
    expect((await unlockedProfile("anni")).projects).toEqual([p]);
    expect((await unlockedProfile("rishii")).projects).toEqual([]);
  });
  it("skips damaged rows instead of failing", async () => {
    const p = await created("anni");
    rows().push(["prj_bad", "nobody", "Bad owner", "", "", "", "SDE", "", "", ""]);
    rows().push(["prj_bad2", "anni", "", "", "", "", "SDE", "", "", ""]);
    rows().push(["prj_bad3", "anni", "Bad category", "", "", "", "Data", "", "", ""]);
    invalidateTableCache();
    expect((await mine("anni")).map((x) => x.projectId)).toEqual([p.projectId]);
  });
});
