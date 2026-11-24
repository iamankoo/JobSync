import "server-only";
import type { MemberId } from "@/config/members";
import { SheetsError } from "@/lib/google-sheets/errors";
import { readConnectionsLocated } from "@/lib/google-sheets/repositories";
import { readDraftLedger } from "./store";

export type DraftListStatus = "Drafted" | "Sent";

export interface DraftListItem {
  draftKey: string;
  company: string;
  person: string;
  designation: string;
  email: string;
  status: DraftListStatus;
  createdAt: string;
}

export interface DraftList {
  /** False while the NF_Drafts tab does not exist. */
  setUp: boolean;
  drafted: number;
  sent: number;
  items: DraftListItem[];
}

/**
 * The SIGNED-IN member's own Network Finder drafts, from the real draft ledger (NF_Drafts) joined with the
 * Connections entry each draft is about. "created" = still a draft in their Gmail; "sent" = the sent-draft tracker
 * saw it sent. Deleted, skipped and failed drafts are not listed. Newest first.
 *
 * `alsoSent` = connections the Outreach Send Ledger confirms as sent by JobSync for this member. Such a contact is shown as Sent and is
 * counted ONCE in `sent` even when it has no draft row, or both ledgers record it (the count is a set union by connection).
 */
type LedgerMap = Awaited<ReturnType<typeof readDraftLedger>>;
type ConnectionFacts = { company?: string; name: string; role?: string; email?: string };

/** What the draft list is built from: the draft ledger (null while its tab does not exist) and the Connections (empty while that tab does not exist). */
export interface DraftListData {
  ledger: LedgerMap | null;
  byId: Map<string, ConnectionFacts>;
}

/** Reads the draft ledger and the Connections TOGETHER (two independent reads). Anything but a missing tab is thrown, as before. */
export async function readDraftListData(): Promise<DraftListData> {
  const [ledger, byId] = await Promise.all([
    readDraftLedger().catch((err: unknown) => {
      if (err instanceof SheetsError && err.code === "schema_invalid") return null;
      throw err;
    }),
    readConnectionsLocated()
      .then((r) => new Map<string, ConnectionFacts>(r.items.map((i) => [i.value.connectionId, i.value])))
      .catch((err: unknown) => {
        if (err instanceof SheetsError && err.code === "schema_invalid") return new Map<string, ConnectionFacts>();
        throw err;
      }),
  ]);
  return { ledger, byId };
}

/** The pure part: joins the member's ledger rows with the Connections (and the confirmed sends in `alsoSent`). */
export function buildDraftList(memberId: MemberId, data: DraftListData, alsoSent: ReadonlySet<string> = new Set()): DraftList {
  const { ledger, byId } = data;
  if (!ledger) return { setUp: false, drafted: 0, sent: 0, items: [] };
  const mine = [...ledger.values()].filter((d) => d.memberId === memberId && d.itemType === "contact" && (d.status === "created" || d.status === "sent"));
  if (mine.length === 0) return { setUp: true, drafted: 0, sent: alsoSent.size, items: [] };
  const items: DraftListItem[] = mine
    .map((d) => {
      const c = byId.get(d.itemId);
      return {
        draftKey: d.draftKey,
        company: c?.company ?? "",
        person: c?.name ?? "",
        designation: c?.role ?? "",
        email: c?.email ?? "",
        status: d.status === "sent" || alsoSent.has(d.itemId) ? ("Sent" as const) : ("Drafted" as const),
        createdAt: d.createdAt,
      };
    })
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const sentIds = new Set<string>([...mine.filter((d) => d.status === "sent").map((d) => d.itemId), ...alsoSent]);
  return { setUp: true, drafted: items.filter((i) => i.status === "Drafted").length, sent: sentIds.size, items };
}

export async function draftListFor(memberId: MemberId, alsoSent: ReadonlySet<string> = new Set()): Promise<DraftList> {
  return buildDraftList(memberId, await readDraftListData(), alsoSent);
}
