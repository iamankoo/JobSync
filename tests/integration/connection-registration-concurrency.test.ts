/**
 * Rapid, simultaneous Connection registrations from several members: nothing is lost or duplicated, each row belongs to the SESSION member who sent it, and the
 * very next read sees every one of them (targeted cache invalidation never leaves Connections stale). In-memory sheet with latency; no network.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

let currentMember = "anni";
vi.mock("@/lib/auth/session", () => ({ getSession: vi.fn(async () => ({ memberId: currentMember, expiresAt: 9_999_999_999 })) }));

import { POST as createRoute } from "@/app/api/connections/route";
import { setSheetsClientForTesting } from "@/lib/google-sheets/client";
import { resetMembersCache } from "@/lib/google-sheets/members-service";
import { listConnections } from "@/lib/google-sheets/connections-service";
import { setTableCacheTtlForTesting } from "@/lib/google-sheets/table";
import type { MemberId } from "@/config/members";
import { FakeSheets } from "../helpers/fake-sheets";

let fake: FakeSheets;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const body = (n: number) => ({ name: `Person ${n}`, company: `Company ${n}`, role: "Manager", email: `p${n}@c${n}.example.com`, roleCategory: "SDE", applyRole: "Software Engineer" });
// getSession is read inside the handler, so each concurrent request carries its member in a header-free way: requests run one handler each, so we set the member per call via a queue.
const post = (n: number) => new Request("http://localhost/api/connections", { method: "POST", headers: { "content-type": "application/json", host: "localhost" }, body: JSON.stringify(body(n)) });

beforeEach(() => {
  fake = new FakeSheets().seedMembers();
  setSheetsClientForTesting({
    getValues: async (r) => { await sleep(15); return fake.getValues(r); },
    appendValues: async (r, v) => { await sleep(20); return fake.appendValues(r, v); },
    updateValues: (r, v) => fake.updateValues(r, v),
    deleteRows: (t, rows) => fake.deleteRows(t, rows),
  });
  setTableCacheTtlForTesting(60_000);
  resetMembersCache();
});
afterEach(() => {
  setSheetsClientForTesting(null);
  setTableCacheTtlForTesting(null);
});

describe("rapid simultaneous registrations", () => {
  it("3 members x 8 Connections sent at the same moment: all 24 saved once, each owned by its sender, and the next list shows all of them", async () => {
    const members: MemberId[] = ["anni", "lukky", "rishii"];
    const owners = new Map<number, MemberId>();
    const results = await Promise.all(
      members.flatMap((m, mi) =>
        Array.from({ length: 8 }, async (_, i) => {
          const n = mi * 100 + i;
          owners.set(n, m);
          // Each request is dispatched with its own member: the mocked session answers per call in dispatch order.
          currentMember = m;
          const res = await createRoute(post(n));
          return { n, status: res.status, id: ((await res.json()).data?.connectionId as string) ?? "" };
        }),
      ),
    );
    expect(results.every((r) => r.status === 201)).toBe(true);
    expect(new Set(results.map((r) => r.id)).size).toBe(24); // 24 distinct ConnectionIDs
    const rows = fake.dataRows("Connections");
    expect(rows).toHaveLength(24); // none lost, none duplicated
    expect(new Set(rows.map((r) => r[12])).size).toBe(24); // 24 distinct recipients
    expect(rows.every((r) => owners.get(Number(r[2].split(" ")[1])) === r[1])).toBe(true); // every row is owned by the member who sent it
    const listed = await listConnections(); // the very next read: not a stale cache
    expect(listed).toHaveLength(24);
    expect(new Set(listed.map((c) => c.connectionId))).toEqual(new Set(results.map((r) => r.id)));
  });

  it("add -> list -> add -> list in quick succession always shows the latest state", async () => {
    currentMember = "lukky";
    for (let i = 0; i < 6; i++) {
      expect((await createRoute(post(500 + i))).status).toBe(201);
      expect(await listConnections()).toHaveLength(i + 1);
    }
  });

  it("a failed save is reported and never half-saved or silently dropped", async () => {
    currentMember = "rishii";
    setSheetsClientForTesting({
      getValues: (r) => fake.getValues(r),
      appendValues: async () => { throw new Error("boom"); },
      updateValues: (r, v) => fake.updateValues(r, v),
      deleteRows: (t, rows) => fake.deleteRows(t, rows),
    });
    const res = await createRoute(post(900));
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(fake.dataRows("Connections")).toHaveLength(0);
  });
});
