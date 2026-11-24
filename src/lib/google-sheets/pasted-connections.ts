import "server-only";
import { MEMBER_IDS, type MemberId } from "@/config/members";
import { FALLBACK_SALUTATION } from "@/config/outreach-wording";
import { CONNECTION_STATUSES } from "@/types/domain";
import { isIsoTimestamp, nowIso } from "@/lib/utils/time";
import { isEmailAddress } from "@/lib/validation/connections";
import { getSheetsClient } from "./client";
import { newId } from "./ids";
import { withWriteLock } from "./lock";
import { rowRange } from "./schema";
import { invalidateTableCache, readTable } from "./table";

/**
 * Rows a member PASTES straight into the Connections sheet are often incomplete: only the e-mail column (M) is filled, so there is no ConnectionID, owner,
 * name, status or timestamps. JobSync skips such a row (it is not a valid Connection), so it would never be drafted. This completes it, so it becomes an
 * ordinary manual Connection (manual-first priority, drafted for all three members, 10-minute delay from now).
 *
 * Only a row whose ConnectionID cell is EMPTY and whose e-mail is a valid address is touched: an older row with an ID but, say, a missing name is left alone.
 * Only EMPTY cells are filled; a value the member typed is never replaced, and a row with a non-empty but invalid status or timestamp is left for a person.
 *   ConnectionID  a new random ID                    MemberID   its own value, else the owner of the nearest valid Connection above it in the sheet
 *   Name          "First Last" read from a first.last@ style address, else the usual "Hiring Team"      Status   "Not Connected"
 *   CreatedAt / UpdatedAt  now
 * Company, role, URLs and notes are never guessed. The write happens under the write lock after a FRESH read, one row at a time, at most `maxRows` per call.
 */
const isMemberId = (v: string): v is MemberId => (MEMBER_IDS as readonly string[]).includes(v);

export interface PastedRowsResult {
  /** Rows completed in this call. */
  completed: number;
  /** Incomplete rows left alone (no valid e-mail is not counted; these have an e-mail but need a person, or no owner could be found). */
  skipped: number;
  /** Completed rows per owner (counts only). */
  byOwner: Partial<Record<MemberId, number>>;
}

const GENERIC_MAILBOXES = new Set(["hr", "careers", "career", "jobs", "job", "info", "hello", "hi", "contact", "recruiting", "recruitment", "recruiter", "talent", "team", "admin", "support", "mail", "office", "work", "apply", "people", "hiring", "sales", "press", "help", "noreply", "no-reply"]);

/** "priya.sharma@x.com" -> "Priya Sharma"; anything that is not clearly a first.last style name -> the usual fallback salutation. */
export function nameFromEmail(email: string): string {
  const local = email.split("@")[0]?.toLowerCase() ?? "";
  if (GENERIC_MAILBOXES.has(local)) return FALLBACK_SALUTATION;
  const parts = local.split(/[._\-+]+/).filter(Boolean);
  if (parts.length < 2 || parts.length > 3 || !parts.every((p) => /^[a-z]{2,20}$/.test(p)) || parts.some((p) => GENERIC_MAILBOXES.has(p))) return FALLBACK_SALUTATION;
  return parts.map((p) => p[0].toUpperCase() + p.slice(1)).join(" ");
}

export async function completePastedConnections(options: { now?: Date; maxRows?: number } = {}): Promise<PastedRowsResult> {
  const maxRows = options.maxRows ?? 25;
  const stamp = nowIso(options.now ?? new Date());
  return withWriteLock(async () => {
    const rows = await readTable("connections", { fresh: true });
    const result: PastedRowsResult = { completed: 0, skipped: 0, byOwner: {} };
    let owner: MemberId | null = null; // owner of the nearest valid Connection above the current row
    for (const { row, cells } of rows) {
      const id = cells[0].trim();
      if (id) {
        if (isMemberId(cells[1].trim())) owner = cells[1].trim() as MemberId;
        continue;
      }
      const email = cells[12].trim();
      if (!isEmailAddress(email)) continue; // nothing to draft to: not a pasted Connection
      if (result.completed >= maxRows) { result.skipped += 1; continue; }
      const own = cells[1].trim();
      const member = isMemberId(own) ? own : own === "" ? owner : null;
      const status = cells[9].trim();
      const created = cells[10].trim();
      const updated = cells[11].trim();
      const statusOk = status === "" || (CONNECTION_STATUSES as readonly string[]).includes(status);
      const stampsOk = (created === "" || isIsoTimestamp(created)) && (updated === "" || isIsoTimestamp(updated));
      if (!member || !statusOk || !stampsOk) { result.skipped += 1; continue; }
      const next = [...cells];
      next[0] = newId("conn");
      next[1] = member;
      if (!next[2].trim()) next[2] = nameFromEmail(email);
      if (!status) next[9] = "Not Connected";
      if (!created) next[10] = stamp;
      if (!updated) next[11] = stamp;
      try {
        await getSheetsClient().updateValues(rowRange("connections", row), [next]);
      } finally {
        invalidateTableCache("connections");
      }
      result.completed += 1;
      result.byOwner[member] = (result.byOwner[member] ?? 0) + 1;
      owner = member;
    }
    return result;
  });
}
