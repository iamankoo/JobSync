import "server-only";
import type { MemberId } from "@/config/members";
import { accessFor, DRAFTS_ENDPOINT } from "./drafts";
import type { FetchLike } from "./oauth";

/**
 * Which JobSync drafts exist in a member's Gmail Drafts folder (read-only `drafts.list`, ids only). This is used ONLY by the send step (which is
 * disabled: sending is permanently off) to skip ledger drafts that are no longer in Gmail.
 *
 * There is NO limit on how many unsent drafts a member's Gmail may hold, and DRAFT CREATION NEVER READS OR DEPENDS ON THIS LISTING: JobSync keeps
 * creating drafts for every eligible Connection however many unsent drafts already exist (duplicates are prevented by the draft ledger, not by a count).
 */
/** Gmail returns at most 500 drafts per page; beyond this many pages the folder is too large to list reliably, which counts as "cannot list". */
export const MAX_LIST_PAGES = 20;
/** A failed listing is not retried for this long. */
const FAILURE_TTL_MS = 10_000;

export type MemberDrafts = { status: "ok"; ids: ReadonlySet<string> } | { status: "not_connected" } | { status: "unavailable"; reason: string };

/** The real Gmail listing: each member's own Drafts folder (read-only `drafts.list`, covered by gmail.compose). */
export function realDraftLister(injected?: FetchLike): { gmailDraftIds(member: MemberId): Promise<MemberDrafts> } {
  // Resolved at call time (never captured when created), so the process-wide presence check always uses the current global fetch.
  const fetchFn: FetchLike = injected ?? ((input, init) => globalThis.fetch(input, init));
  return {
    gmailDraftIds: async (member) => {
      const access = await accessFor(member, fetchFn);
      if (!access.ok) return access.status === "failed" ? { status: "unavailable", reason: access.reason ?? "authorisation unavailable" } : { status: "not_connected" };
      const ids = new Set<string>();
      let pageToken = "";
      for (let page = 0; page < MAX_LIST_PAGES; page++) {
        let res: Response;
        try {
          res = await fetchFn(`${DRAFTS_ENDPOINT}?maxResults=500&fields=${encodeURIComponent("nextPageToken,drafts(id)")}${pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : ""}`, {
            method: "GET",
            headers: { Authorization: `Bearer ${access.token}` },
            signal: AbortSignal.timeout(15_000),
          });
        } catch {
          return { status: "unavailable", reason: "Gmail unavailable" };
        }
        if (!res.ok) return { status: "unavailable", reason: `Gmail answered ${res.status}` };
        // Gmail answers 204 (no content, no body) for a Drafts folder with no drafts at all: that is a complete, empty listing, not an unreadable answer.
        if (res.status === 204) return { status: "ok", ids };
        const body = (await res.json().catch(() => null)) as { drafts?: { id?: string }[]; nextPageToken?: string } | null;
        if (!body) return { status: "unavailable", reason: "unreadable Gmail answer" };
        for (const d of body.drafts ?? []) if (d.id) ids.add(d.id);
        if (!body.nextPageToken) return { status: "ok", ids };
        pageToken = body.nextPageToken;
      }
      return { status: "unavailable", reason: "too many drafts to count" };
    },
  };
}

/**
 * Which ledger drafts still exist as real drafts in the member's Gmail, from one `drafts.list` call (ids only, one paged call
 * per member). The send step asks this BEFORE reading or claiming a draft: a ledger draft that is not in the listing is not a pending draft (sent or
 * deleted outside JobSync), so it is skipped without a single further Gmail call and without spending the send time slice.
 *
 * It only ever says "absent" for a complete, successful listing. Any failure (HTTP error, timeout, no permission, too many pages, member not connected)
 * is "unknown", and "unknown" never skips anything: the normal, fully verified path runs instead. A listing is reused for `ttlMs`; a failure is not.
 */
export const PRESENCE_TTL_MS = 45_000;
export type DraftPresenceAnswer = "present" | "absent" | "unknown";
export interface DraftPresence {
  has(member: MemberId, gmailDraftId: string): Promise<DraftPresenceAnswer>;
  invalidate(): void;
}

export function createDraftPresence(opts: { list: (member: MemberId) => Promise<MemberDrafts>; ttlMs?: number; now?: () => number }): DraftPresence {
  const ttl = opts.ttlMs ?? PRESENCE_TTL_MS;
  const now = opts.now ?? Date.now;
  const memo = new Map<MemberId, { at: number; ids: ReadonlySet<string> | null }>();
  const inflight = new Map<MemberId, Promise<ReadonlySet<string> | null>>();
  const idsOf = async (member: MemberId): Promise<ReadonlySet<string> | null> => {
    const hit = memo.get(member);
    if (hit && now() - hit.at < (hit.ids ? ttl : FAILURE_TTL_MS)) return hit.ids;
    let running = inflight.get(member);
    if (!running) {
      running = (async () => {
        let listed: MemberDrafts;
        try {
          listed = await opts.list(member);
        } catch {
          listed = { status: "unavailable", reason: "Gmail could not be read" };
        }
        const ids = listed.status === "ok" ? listed.ids : null;
        memo.set(member, { at: now(), ids });
        return ids;
      })().finally(() => inflight.delete(member));
      inflight.set(member, running);
    }
    return running;
  };
  return {
    async has(member, gmailDraftId) {
      const ids = await idsOf(member);
      return ids === null ? "unknown" : ids.has(gmailDraftId) ? "present" : "absent";
    },
    invalidate() {
      memo.clear();
    },
  };
}

let sharedPresence: DraftPresence | undefined;
/** The process-wide presence check used by the production send step. */
export function getDraftPresence(): DraftPresence {
  return (sharedPresence ??= createDraftPresence({ list: (m) => realDraftLister().gmailDraftIds(m) }));
}
