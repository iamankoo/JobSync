import { protectedRoute } from "@/lib/api/protected-route";
import { ok, readJsonBody } from "@/lib/api/responses";
import { deleteProject, updateProject } from "@/lib/google-sheets/projects-service";
import { requireProfileUnlock } from "@/lib/profile/lock-service";
import { jobIdSchema } from "@/lib/validation/applications";
import { projectInputSchema } from "@/lib/validation/projects";

/** Edits one of the caller's OWN projects (another member's id answers 404, like a missing project). */
export const PUT = protectedRoute<{ projectId: string }>(
  async ({ req, memberId, params }) => {
    await requireProfileUnlock(req, memberId);
    const id = jobIdSchema.parse(params.projectId);
    const input = projectInputSchema.parse(await readJsonBody(req));
    return ok(await updateProject(memberId, id, input));
  },
  { mutates: true },
);

export const DELETE = protectedRoute<{ projectId: string }>(
  async ({ req, memberId, params }) => {
    await requireProfileUnlock(req, memberId);
    const id = jobIdSchema.parse(params.projectId);
    return ok(await deleteProject(memberId, id));
  },
  { mutates: true },
);
