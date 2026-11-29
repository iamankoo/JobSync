import type { MemberId } from "@/config/members";

/**
 * Per-member Project Keywords. A Connection has ONE keyword field that every member's draft reads, so a keyword written for one member's projects
 * could otherwise steer another member's selection. Text may carry member tags:
 *
 *   "Voice AI, RAG [anni] Voice AI [lukky] Agentic AI, MCP"
 *
 * Text before the first tag is the shared default; a tagged part applies only to that member (and replaces the shared default for them). A member
 * without a tag uses the shared default. Text without any tag is unchanged: it is the shared default for everybody (the existing behaviour).
 * Pure; safe in the browser.
 */
const TAG = /\[(anni|lukky|rishii)\]/gi;

export function keywordForMember(memberId: MemberId, text: string | undefined | null): string {
  const raw = (text ?? "").trim();
  if (!raw) return "";
  const parts: { tag: string | null; text: string }[] = [];
  let last = 0;
  let tag: string | null = null;
  for (const m of raw.matchAll(TAG)) {
    parts.push({ tag, text: raw.slice(last, m.index) });
    tag = m[1].toLowerCase();
    last = (m.index ?? 0) + m[0].length;
  }
  parts.push({ tag, text: raw.slice(last) });
  const clean = (s: string) => s.replace(/\s+/g, " ").replace(/^[\s,;|]+|[\s,;|]+$/g, "").trim();
  const mine = parts.filter((p) => p.tag === memberId).map((p) => clean(p.text)).filter(Boolean).join(", ");
  if (mine) return mine;
  return parts.filter((p) => p.tag === null).map((p) => clean(p.text)).filter(Boolean).join(", ");
}
