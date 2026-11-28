import { protectedRoute } from "@/lib/api/protected-route";
import { ok, readJsonBody } from "@/lib/api/responses";
import { DomainError } from "@/lib/google-sheets/errors";
import { addProject, listProjects } from "@/lib/google-sheets/projects-service";
import { requireProfileUnlock } from "@/lib/profile/lock-service";
import { projectInputSchema } from "@/lib/validation/projects";

/** The SIGNED-IN member's own projects (never anyone else's), only with an unlocked Profile. */
export const GET = protectedRoute(async ({ req, memberId }) => {
  await requireProfileUnlock(req, memberId);
  const list = await listProjects(memberId);
  if (!list) throw new DomainError("projects_unavailable", "Projects are not set up yet (the MemberProjects tab is missing).");
  return ok(list);
});

/** Adds one project to the caller's own library. At most 30 per member, enforced here (the 31st is rejected with 409). */
export const POST = protectedRoute(
  async ({ req, memberId }) => {
    await requireProfileUnlock(req, memberId);
    const input = projectInputSchema.parse(await readJsonBody(req));
    return ok(await addProject(memberId, input), 201);
  },
  { mutates: true },
);
