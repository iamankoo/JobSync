/**
 * Manually added Connections (by Anni, Lukky or Rishii) come FIRST and are never left behind: they are drafted before any imported or Network Finder
 * Connection, at ANY age (no 30-day cut-off), retried after a failure or a missing Gmail connection, and never drafted twice. Mock Gmail, in-memory ledger.
 */
import { describe, expect, it } from "vitest";
import type { MemberId } from "@/config/members";
import { loadNetworkFinderConfig } from "@/lib/network-finder/config";
import { runPendingDrafts, type PipelineDeps } from "@/lib/network-finder/pipeline";
import { MockMailboxes } from "../../helpers/network-finder-mocks";

const T0 = Date.parse("2026-11-24T10:00:00.000Z");
const MIN = 60_000;
const DAY = 86_400_000;
const MEMBERS: MemberId[] = ["anni", "lukky", "rishii"];

type Conn = Record<string, unknown> & { connectionId: string; email: string };
const base = (id: string, ageMs: number, owner: MemberId, notes: string, extra: Record<string, unknown> = {}): Conn => ({
  connectionId: id, memberId: owner, name: `Person ${id}`, company: "Acme", email: `${id}@acme.example.com`, status: "Not Connected",
  createdAt: new Date(T0 - ageMs).toISOString(), notes, ...extra,
});
const manual = (id: string, ageMs: number, owner: MemberId = "anni", extra: Record<string, unknown> = {}) => base(id, ageMs, owner, "", extra);
const imported = (id: string, ageMs: number) => base(id, ageMs, "anni", "Source: Outreach Database c_1\nContact: person-and-company");
const finder = (id: string, ageMs: number) => base(id, ageMs, "anni", "Source: Network Finder — YC → apollo");

function worker(list: Conn[], limit = 10) {
  const mail = new MockMailboxes();
  const config = loadNetworkFinderConfig({ NETWORK_FINDER_ENABLED: "true" } as unknown as NodeJS.ProcessEnv);
  // The production wiring reads the whole draft ledger once per run (snapshot): that is how a Connection whose last attempt failed waits behind untried ones.
  Object.assign(mail, { snapshot: async () => new Map(mail.rows.map((r) => [r.draftKey, { status: r.status }])) });
  const deps = { config, drafts: mail, connections: { list: async () => list }, registry: { all: async () => [] }, runState: {}, now: () => new Date(T0) } as unknown as PipelineDeps;
  return { mail, run: (l = limit) => runPendingDrafts(deps, { limit: l }) };
}
const draftedIds = (mail: MockMailboxes) => [...new Set(mail.drafts.map((d) => String(d.to).split("@")[0]))];

describe("manual Connections come first", () => {
  it("with room for ONE Connection per run: manual, then imported, then Network Finder, whatever their ages", async () => {
    const w = worker([finder("nf", 1 * MIN * 30), imported("imp", 5 * DAY), manual("man", 20 * MIN)], 1);
    await w.run();
    expect(draftedIds(w.mail)).toEqual(["man"]);
    await w.run();
    expect(draftedIds(w.mail)).toEqual(["man", "imp"]);
    await w.run();
    expect(draftedIds(w.mail)).toEqual(["man", "imp", "nf"]);
  });

  it("Connections added by Anni, Lukky and Rishii are all drafted before ANY of 8 older imported ones", async () => {
    const list = [...Array.from({ length: 8 }, (_, i) => imported(`imp${i}`, (40 - i) * DAY)), manual("byAnni", 30 * MIN, "anni"), manual("byLukky", 25 * MIN, "lukky"), manual("byRishii", 20 * MIN, "rishii")];
    const w = worker(list, 3);
    await w.run();
    expect(draftedIds(w.mail).sort()).toEqual(["byAnni", "byLukky", "byRishii"]);
    for (const m of MEMBERS) expect(w.mail.of(m).map((d) => String(d.to).split("@")[0]).sort()).toEqual(["byAnni", "byLukky", "byRishii"]);
  });

  it("no manual Connection is left: 30 of them (every owner, ages from 20 minutes to 400 days) beside 30 imports, run 4 at a time until done: all drafted for all three members, once each, every manual before any import", async () => {
    const owners: MemberId[] = ["anni", "lukky", "rishii"];
    const list = [
      ...Array.from({ length: 30 }, (_, i) => imported(`imp${String(i).padStart(2, "0")}`, (2 + i) * DAY)),
      ...Array.from({ length: 30 }, (_, i) => manual(`man${String(i).padStart(2, "0")}`, i === 0 ? 20 * MIN : (i * 14) * DAY, owners[i % 3])),
    ];
    const w = worker(list, 4);
    let guard = 0;
    for (let r = await w.run(); r.remaining > 0 && guard < 40; r = await w.run()) guard += 1;
    expect(guard).toBeLessThan(40);
    for (const c of list) for (const m of MEMBERS) expect(w.mail.of(m).filter((d) => d.to === c.email), `${c.connectionId} for ${m}`).toHaveLength(1);
    expect(w.mail.drafts).toHaveLength(60 * 3);
    const order = draftedIds(w.mail);
    const lastManual = Math.max(...order.map((id, i) => (id.startsWith("man") ? i : -1)));
    const firstImport = order.findIndex((id) => id.startsWith("imp"));
    expect(lastManual).toBeLessThan(firstImport); // the whole manual queue is finished before the first imported Connection
  });
});

describe("manual Connections never age out", () => {
  it("a manual Connection that is 90, 400 and 2000 days old and has no drafts is still drafted for all three members (it used to be skipped after 30 days)", async () => {
    const w = worker([manual("old90", 90 * DAY), manual("old400", 400 * DAY, "lukky"), manual("old2000", 2000 * DAY, "rishii")]);
    expect(await w.run()).toMatchObject({ checked: 3, created: 9 });
    expect(draftedIds(w.mail).sort()).toEqual(["old2000", "old400", "old90"]);
  });

  it("an imported Connection still follows the existing rules (it is not a manual one): nothing changes for it", async () => {
    const w = worker([imported("imp", 10 * DAY)]);
    expect(await w.run()).toMatchObject({ created: 3 });
  });
});

describe("manual Connections are retried until they are complete, and never drafted twice", () => {
  it("a member whose Gmail is not connected is skipped for now and gets their draft after reconnecting; the other two are not drafted again", async () => {
    const w = worker([manual("m1", 30 * MIN), manual("m2", 40 * MIN, "lukky")]);
    w.mail.connected.delete("rishii");
    await w.run();
    expect(w.mail.of("anni")).toHaveLength(2);
    expect(w.mail.of("lukky")).toHaveLength(2);
    expect(w.mail.of("rishii")).toHaveLength(0);
    w.mail.connected.add("rishii");
    expect(await w.run()).toMatchObject({ created: 2 }); // only Rishii's two
    expect(w.mail.of("rishii")).toHaveLength(2);
    expect(w.mail.of("anni")).toHaveLength(2);
    expect(w.mail.of("lukky")).toHaveLength(2);
    await w.run();
    expect(w.mail.drafts).toHaveLength(6);
  });

  it("a failed draft is retried on later runs until it succeeds, without repeating the drafts that worked", async () => {
    const w = worker([manual("m1", 30 * MIN)]);
    w.mail.failFor.add("lukky");
    await w.run();
    await w.run();
    expect(w.mail.of("lukky")).toHaveLength(0);
    expect(w.mail.of("anni")).toHaveLength(1);
    w.mail.failFor.delete("lukky");
    await w.run();
    expect(w.mail.of("lukky")).toHaveLength(1);
    await w.run();
    expect(w.mail.drafts).toHaveLength(3);
  });

  it("one broken Connection does not hold up the rest of the queue", async () => {
    const w = worker([manual("bad", 50 * MIN), manual("ok1", 40 * MIN), manual("ok2", 30 * MIN)], 1);
    w.mail.failFor.add("rishii"); // every Connection fails for Rishii only: the others' drafts still complete in order
    await w.run();
    await w.run();
    await w.run();
    for (const m of ["anni", "lukky"] as MemberId[]) expect(w.mail.of(m)).toHaveLength(3);
  });

  it("a Connection already marked Messaged or Connected, or without an e-mail address, is not drafted (nothing to send), and does not block the others", async () => {
    const w = worker([manual("msg", 30 * MIN, "anni", { status: "Messaged" }), manual("conn", 30 * MIN, "anni", { status: "Connected" }), manual("noemail", 30 * MIN, "anni", { email: "" }), manual("fine", 30 * MIN)]);
    await w.run();
    expect(draftedIds(w.mail)).toEqual(["fine"]);
  });
});
