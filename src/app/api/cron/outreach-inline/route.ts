import { createHash, timingSafeEqual } from "node:crypto";
import { after } from "next/server";
import { errorJson } from "@/lib/api/responses";
import { runOutreachInBackground } from "@/lib/outreach/background";
import { loadOutreachConfig } from "@/lib/outreach/config";

// Next.js requires route segment config to be a literal (an imported constant fails the production build).
// 180 s: above the cycle's own 110 s hard stop (HARD_STOP_MS) and far below the 300 s Vercel Hobby maximum. It only caps a hung run; billing follows the real run time.
export const maxDuration = 180;
const digest = (v: string) => createHash("sha256").update(v).digest();

/**
 * Outreach cycle for VERCEL: ONE checkpointed cycle per call, run as `after()` background work of this request.
 *
 *   GET /api/cron/outreach-inline      Authorization: Bearer $OUTREACH_CRON_SECRET
 *
 * Why a separate endpoint: the long-running Netlify background runner (/api/cron/outreach) cannot exist inside a Vercel Hobby function (300 s maximum, and
 * its memory budget would be exhausted by a runner that is alive around the clock). Each call here does one bounded cycle (about 45-90 s) and ends; the next
 * cron-job.org call continues from the durable state in Google Sheets. Calls are idempotent and never overlap: the cycle's run lock lives in the Outreach
 * State tab, so a call that arrives while a cycle (from any host) is running does nothing.
 *
 * The cycle imports Connections, drafts for the three members and raises the 100-Connection notification. It NEVER sends e-mail (SENDING_ENABLED is false).
 * Only active on Vercel (the platform sets VERCEL); anywhere else it answers 404, so it can never become a second runner on another host by accident.
 * OFF unless OUTREACH_ENABLED=true. The endpoint answers 202 within milliseconds (the scheduler gives up after 30 s). Results (counts only) are logged as `[outreach] {...}`.
 */
export async function GET(req: Request) {
  if (!process.env.VERCEL) return errorJson(404, "not_found", "Not available on this host.");
  const secret = process.env.OUTREACH_CRON_SECRET;
  if (!secret) return errorJson(503, "cron_disabled", "The outreach endpoint is not configured (OUTREACH_CRON_SECRET is not set).");
  const given = req.headers.get("authorization") ?? "";
  if (!timingSafeEqual(digest(given), digest(`Bearer ${secret}`))) return errorJson(401, "unauthenticated", "Invalid credentials.");
  if (!loadOutreachConfig().enabled) return errorJson(503, "disabled", "Outreach is switched off (OUTREACH_ENABLED).");
  after(() => runOutreachInBackground());
  return Response.json({ data: { accepted: true } }, { status: 202, headers: { "Cache-Control": "no-store" } });
}
