/**
 * Stress test for the lock-free (bounded-parallel) Connection append. Registrations are plain appends of new rows with random IDs, so they no longer queue
 * behind the write lock; edits and deletes (read-modify-write by row number) still do. Verifies: no lost rows, no duplicate IDs, correct MemberID ownership,
 * bounded parallelism, edits/deletes unharmed by simultaneous appends, and no stuck slot after failures. In-memory sheet with jittered latency; no network.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

let currentMember = "anni";
vi.mock("@/lib/auth/session", () => ({ getSession: vi.fn(async () => ({ memberId: currentMember, expiresAt: 9_999_999_999 })) }));

import { POST as createRoute } from "@/app/api/connections/route";
import { setSheetsClientForTesting, type SheetsClient } from "@/lib/google-sheets/client";
import { resetMembersCache } from "@/lib/google-sheets/members-service";
import { createConnection, deleteConnection, listConnections, MAX_PARALLEL_APPENDS, updateConnection } from "@/lib/google-sheets/connections-service";
import { setTableCacheTtlForTesting } from "@/lib/google-sheets/table";
import type { MemberId } from "@/config/members";
import { FakeSheets } from "../helpers/fake-sheets";

const MEMBERS: MemberId[] = ["anni", "lukky", "rishii"];
let fake: FakeSheets;
let inFlight = 0;
let maxInFlight = 0;
let failNext = 0;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const jitter = () => 5 + Math.floor(Math.random() * 20);

const input = (n: number) => ({ name: `Person ${n}`, company: `Company ${n}`, role: "Manager", email: `p${n}@c${n}.example.com`, roleCategory: "SDE", applyRole: "Software Engineer", status: "Not Connected" }) as never;
const post = (n: number) => new Request("http://localhost/api/connections", { method: "POST", headers: { "content-type": "application/json", host: "localhost" }, body: JSON.stringify(input(n)) });
const nOf = (name: string) => Number(name.split(" ")[1]);

beforeEach(() => {
  fake = new FakeSheets().seedMembers();
  inFlight = 0;
  maxInFlight = 0;
  failNext = 0;
  const client: SheetsClient = {
    getValues: async (r) => { await sleep(5); return fake.getValues(r); },
    appendValues: async (r, v) => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      try {
        await sleep(jitter());
        if (failNext > 0) { failNext -= 1; throw new Error("simulated Sheets failure"); }
        return await fake.appendValues(r, v);
      } finally {
        inFlight -= 1;
      }
    },
    updateValues: async (r, v) => { await sleep(jitter()); return fake.updateValues(r, v); },
    deleteRows: async (t, rows) => { await sleep(jitter()); return fake.deleteRows(t, rows); },
  };
  setSheetsClientForTesting(client);
  setTableCacheTtlForTesting(60_000);
  resetMembersCache();
});
afterEach(() => {
  setSheetsClientForTesting(null);
  setTableCacheTtlForTesting(null);
});

describe("simultaneous registrations by Anni, Lukky and Rishii", () => {
  it("3 members x 20 at the same moment (60 requests): every row saved once, unique IDs, correct owners, bounded parallelism", async () => {
    const owner = new Map<number, MemberId>();
    const started = Date.now();
    const results = await Promise.all(
      MEMBERS.flatMap((m, mi) =>
        Array.from({ length: 20 }, async (_, i) => {
          const n = mi * 1000 + i;
          owner.set(n, m);
          currentMember = m; // the session is read synchronously when the handler starts
          const res = await createRoute(post(n));
          return { n, status: res.status, id: ((await res.json()).data?.connectionId as string) ?? "" };
        }),
      ),
    );
    const elapsed = Date.now() - started;
    expect(results.every((r) => r.status === 201)).toBe(true);
    expect(new Set(results.map((r) => r.id)).size).toBe(60); // no duplicate IDs
    const rows = fake.dataRows("Connections");
    expect(rows).toHaveLength(60); // no lost rows, none written twice
    expect(new Set(rows.map((r) => r[0])).size).toBe(60);
    expect(new Set(rows.map((r) => r[12])).size).toBe(60); // every recipient once
    expect(rows.every((r) => owner.get(nOf(r[2])) === r[1])).toBe(true); // each row owned by the member whose request created it
    expect(maxInFlight).toBeGreaterThan(1); // they really ran in parallel...
    expect(maxInFlight).toBeLessThanOrEqual(MAX_PARALLEL_APPENDS); // ...but never more than the bound
    expect(elapsed).toBeLessThan(60 * 12); // 60 appends of 5-25 ms one after another would take about 900 ms
    expect((await listConnections()).map((c) => c.connectionId).sort()).toEqual(results.map((r) => r.id).sort()); // the next read sees every one
  });

  it("registrations running while others are edited and deleted (row-number work) damage nothing", async () => {
    const seed: string[] = [];
    for (let i = 0; i < 10; i++) seed.push((await createConnection("anni", input(i), new Date(), { notify: false })).connectionId);
    const work: Promise<unknown>[] = [];
    for (let i = 0; i < 30; i++) {
      const m = MEMBERS[i % 3];
      currentMember = m;
      work.push(createRoute(post(100 + i)));
      if (i === 5) work.push(updateConnection("anni", seed[2], { name: "Person 2 Edited" } as never));
      if (i === 8) work.push(deleteConnection("anni", seed[0]));
      if (i === 12) work.push(updateConnection("anni", seed[7], { name: "Person 7 Edited" } as never));
      if (i === 20) work.push(deleteConnection("anni", seed[5]));
    }
    await Promise.all(work);
    const list = await listConnections();
    expect(list).toHaveLength(10 - 2 + 30); // 2 deleted, 30 added, nothing else lost
    const byId = new Map(list.map((c) => [c.connectionId, c]));
    expect(byId.has(seed[0])).toBe(false);
    expect(byId.has(seed[5])).toBe(false);
    expect(byId.get(seed[2])?.name).toBe("Person 2 Edited"); // the edits hit the right rows
    expect(byId.get(seed[7])?.name).toBe("Person 7 Edited");
    for (const id of [seed[1], seed[3], seed[4], seed[6], seed[8], seed[9]]) expect(byId.get(id)?.name).toMatch(/^Person \d$/); // untouched rows are intact
    expect(new Set(list.map((c) => c.connectionId)).size).toBe(list.length);
    expect(list.filter((c) => nOf(c.name) >= 100).every((c) => c.memberId === MEMBERS[(nOf(c.name) - 100) % 3])).toBe(true);
  });

  it("failed appends are reported, free their slot, and never block later registrations", async () => {
    failNext = 6;
    currentMember = "lukky";
    const first = await Promise.all(Array.from({ length: 10 }, (_, i) => createRoute(post(300 + i))));
    const ok = first.filter((r) => r.status === 201).length;
    expect(first.filter((r) => r.status >= 400).length).toBe(6); // exactly the failed ones are reported as failures
    expect(fake.dataRows("Connections")).toHaveLength(ok); // a failed save left no half-written row
    const second = await Promise.all(Array.from({ length: 12 }, (_, i) => createRoute(post(400 + i)))); // no slot was leaked: all complete
    expect(second.every((r) => r.status === 201)).toBe(true);
    expect(fake.dataRows("Connections")).toHaveLength(ok + 12);
  });

  it("the write lock is still used by edit and delete (they stay serialised): two edits of one row both apply, in order", async () => {
    const c = await createConnection("anni", input(1), new Date(), { notify: false });
    await Promise.all([updateConnection("anni", c.connectionId, { name: "Person 1 First" } as never), updateConnection("anni", c.connectionId, { company: "Second Co" } as never)]);
    const after = (await listConnections()).find((x) => x.connectionId === c.connectionId)!;
    expect(after.name).toBe("Person 1 First"); // neither edit overwrote the other's field
    expect(after.company).toBe("Second Co");
  });
});
