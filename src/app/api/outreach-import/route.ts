import { z } from "zod";
import { protectedRoute } from "@/lib/api/protected-route";
import { ok, readJsonBody } from "@/lib/api/responses";
import { getOutreachImportSwitch, setOutreachImportSwitch } from "@/lib/outreach/import-switch-store";

const bodySchema = z.object({ on: z.boolean() }).strict();

/**
 * The Outreach Import ON/OFF switch (sidebar). Stored in the Outreach Database's Outreach State tab (see lib/outreach/import-switch.ts) and enforced
 * by the runner itself, so it works without the page being open.
 *
 *   GET /api/outreach-import          -> { on, updatedAt, updatedBy }
 *   PUT /api/outreach-import {on}     -> the state as stored AFTER the change (read back)
 */
export const GET = protectedRoute(async () => ok(await getOutreachImportSwitch()));

export const PUT = protectedRoute(
  async ({ req, memberId }) => {
    const { on } = bodySchema.parse(await readJsonBody(req));
    return ok(await setOutreachImportSwitch(on, memberId));
  },
  { mutates: true },
);
