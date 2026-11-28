import "server-only";
import type { MemberId } from "@/config/members";
import { listProjects } from "@/lib/google-sheets/projects-service";
import { matchProjects, type ProjectMatchResult } from "./matching";

/**
 * The projects an email from `memberId` may mention for one connection: the matcher run on THAT member's OWN library only (the library is
 * read by member id, so another member's projects can never be selected). Drafting reaches the same rule through `existingProjects` (network-finder/gateways.ts) and `composeFixedEmail` (network-finder/fixed-template.ts), which
 * read the library only when a connection has Project Keywords. A missing MemberProjects tab (null) is the same as an empty library.
 */
export async function selectProjectsFor(memberId: MemberId, connection: { projectKeyword?: string }): Promise<ProjectMatchResult> {
  const own = (await listProjects(memberId)) ?? [];
  return matchProjects(connection.projectKeyword, own);
}
