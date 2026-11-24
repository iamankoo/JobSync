/**
 * Targeted cache invalidation: a write to ONE tab drops only that tab's cached read (so navigation after a write does not re-read every large tab), and a
 * Connections read is never stale after any write that can change it. In-memory sheet with a read counter; no network.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/auth/session", () => ({ getSession: vi.fn() }));

import { getSession } from "@/lib/auth/session";
import { POST as createRoute } from "@/app/api/connections/route";
import { PUT as updateRoute, DELETE as deleteRoute } from "@/app/api/connections/[connectionId]/route";
import { setSheetsClientForTesting } from "@/lib/google-sheets/client";
import { resetMembersCache } from "@/lib/google-sheets/members-service";
import { listConnections, createConnection, updateConnection, deleteConnection } from "@/lib/google-sheets/connections-service";
import { appendChatMessage, appendConnection, deleteTabRows, readChatMessagesLocated, readConnectionsLocated, readJobsLocated, appendJob } from "@/lib/google-sheets/repositories";
import { invalidateTableCache, readTable, setTableCacheTtlForTesting } from "@/lib/google-sheets/table";
import type { Connection, Job } from "@/types/domain";
import type { MemberId } from "@/config/members";
import { FakeSheets } from "../helpers/fake-sheets";

let fake: FakeSheets;
let reads: string[];
const tabOf = (range: string) => range.split("!")[0].replace(/'/g, "");
const readsOf = (tab: string) => reads.filter((r) => r === tab).length;

const conn = (id: string, name = "Person"): Connection => ({
  connectionId: id, memberId: "anni", name, company: "Acme", status: "Not Connected", createdAt: "2026-11-24T10:00:00.000Z", updatedAt: "2026-11-24T10:00:00.000Z",
});

beforeEach(() => {
  fake = new FakeSheets().seedMembers();
  reads = [];
  setSheetsClientForTesting({
    getValues: async (r) => { reads.push(tabOf(r)); return fake.getValues(r); },
    appendValues: (r, v) => fake.appendValues(r, v),
    updateValues: (r, v) => fake.updateValues(r, v),
    deleteRows: (t, rows) => fake.deleteRows(t, rows),
  });
  setTableCacheTtlForTesting(60_000);
  resetMembersCache();
});
afterEach(() => {
  setSheetsClientForTesting(null);
  setTableCacheTtlForTesting(null);
  vi.mocked(getSession).mockReset();
});

describe("per-tab invalidation", () => {
  it("a Connections write drops ONLY the Connections read; Jobs and ChatMessages stay cached", async () => {
    await Promise.all([readConnectionsLocated(), readJobsLocated(), readChatMessagesLocated()]);
    const before = { c: readsOf("Connections"), j: readsOf("Jobs"), m: readsOf("ChatMessages") };
    await appendConnection(conn("conn_1"));
    await Promise.all([readConnectionsLocated(), readJobsLocated(), readChatMessagesLocated()]);
    expect(readsOf("Connections")).toBe(before.c + 1);
    expect(readsOf("Jobs")).toBe(before.j);
    expect(readsOf("ChatMessages")).toBe(before.m);
  });

  it("a chat write drops only the chat tab; Connections stay cached", async () => {
    await Promise.all([readConnectionsLocated(), readChatMessagesLocated()]);
    const c = readsOf("Connections"), m = readsOf("ChatMessages");
    await appendChatMessage({ messageId: "msg_1", memberId: "anni", text: "hi", createdAt: "2026-11-24T10:00:00.000Z" } as never);
    await Promise.all([readConnectionsLocated(), readChatMessagesLocated()]);
    expect(readsOf("Connections")).toBe(c);
    expect(readsOf("ChatMessages")).toBe(m + 1);
  });

  it("a write that is NOT narrowed (a Job) still clears every tab, exactly as before", async () => {
    await Promise.all([readConnectionsLocated(), readJobsLocated(), readChatMessagesLocated()]);
    const c = readsOf("Connections"), m = readsOf("ChatMessages");
    await appendJob({ jobId: "job_1", memberId: "anni", company: "Acme", jobRole: "SDE", status: "Not Applied", createdAt: "2026-11-24T10:00:00.000Z", updatedAt: "2026-11-24T10:00:00.000Z" } as unknown as Job);
    await Promise.all([readConnectionsLocated(), readChatMessagesLocated()]);
    expect(readsOf("Connections")).toBe(c + 1);
    expect(readsOf("ChatMessages")).toBe(m + 1);
  });

  it("deleteTabRows clears only the tab it deleted from", async () => {
    await appendConnection(conn("conn_1"));
    await Promise.all([readConnectionsLocated(), readJobsLocated()]);
    const j = readsOf("Jobs"), c = readsOf("Connections");
    const { items } = await readConnectionsLocated();
    await deleteTabRows("connections", [items[0].row]);
    expect((await readConnectionsLocated()).items).toHaveLength(0);
    await readJobsLocated();
    expect(readsOf("Connections")).toBe(c + 1);
    expect(readsOf("Jobs")).toBe(j);
  });

  it("invalidateTableCache() with no argument still clears everything", async () => {
    await Promise.all([readConnectionsLocated(), readJobsLocated()]);
    const c = readsOf("Connections"), j = readsOf("Jobs");
    invalidateTableCache();
    await Promise.all([readConnectionsLocated(), readJobsLocated()]);
    expect(readsOf("Connections")).toBe(c + 1);
    expect(readsOf("Jobs")).toBe(j + 1);
  });

  it("a read already under way when its tab is written is never cached or reused afterwards", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let slowOnce = true;
    setSheetsClientForTesting({
      getValues: async (r) => {
        reads.push(tabOf(r));
        const snapshot = await fake.getValues(r); // the data as it was when the read STARTED
        if (tabOf(r) === "Connections" && slowOnce) { slowOnce = false; await gate; }
        return snapshot;
      },
      appendValues: (r, v) => fake.appendValues(r, v),
      updateValues: (r, v) => fake.updateValues(r, v),
      deleteRows: (t, rows) => fake.deleteRows(t, rows),
    });
    const old = readConnectionsLocated(); // starts, stuck on the gate: it will return the empty list
    await new Promise((r) => setTimeout(r, 5));
    await appendConnection(conn("conn_new")); // a write lands while that read is in flight
    release();
    expect((await old).items).toHaveLength(0); // the old read returns what it saw...
    expect((await readConnectionsLocated()).items.map((i) => i.value.connectionId)).toEqual(["conn_new"]); // ...but the next read sees the write: not the stale one
  });

  it("the other tabs' cached reads are still used while a Connections read is in flight and then invalidated", async () => {
    await readJobsLocated();
    const j = readsOf("Jobs");
    await appendConnection(conn("conn_1"));
    await readJobsLocated();
    expect(readsOf("Jobs")).toBe(j);
  });
});

describe("Connections are never stale after a write", () => {
  const as = (m: MemberId) => vi.mocked(getSession).mockResolvedValue({ memberId: m, expiresAt: 9_999_999_999 });
  const post = (body: unknown) => new Request("http://localhost/api/connections", { method: "POST", headers: { "content-type": "application/json", host: "localhost" }, body: JSON.stringify(body) });
  const body = (n: number) => ({ name: `Person ${n}`, company: "Acme", role: "Manager", email: `p${n}@acme.example`, roleCategory: "SDE", applyRole: "Software Engineer" });

  it("create -> list shows it at once, even with a warm cache", async () => {
    await listConnections(); // warm
    const c = await createConnection("anni", { ...body(1), status: "Not Connected" } as never);
    expect((await listConnections()).map((x) => x.connectionId)).toContain(c.connectionId);
  });

  it("update and delete are visible at once in the next list", async () => {
    const c = await createConnection("anni", { ...body(2), status: "Not Connected" } as never);
    await listConnections(); // warm
    await updateConnection("anni", c.connectionId, { status: "Messaged" } as never);
    expect((await listConnections()).find((x) => x.connectionId === c.connectionId)?.status).toBe("Messaged");
    await deleteConnection("anni", c.connectionId);
    expect((await listConnections()).some((x) => x.connectionId === c.connectionId)).toBe(false);
  });

  it("through the API routes: add, edit, delete are each reflected in the very next read", async () => {
    as("lukky");
    const res = await createRoute(post(body(3)));
    expect(res.status).toBe(201);
    const id = (await res.json()).data.connectionId as string;
    expect((await readTable("connections")).some((r) => r.cells[0] === id)).toBe(true);
    const put = await updateRoute(new Request("http://localhost/x", { method: "PUT", headers: { "content-type": "application/json", host: "localhost" }, body: JSON.stringify({ name: "Renamed" }) }), { params: Promise.resolve({ connectionId: id }) });
    expect(put.status).toBe(200);
    expect((await listConnections()).find((x) => x.connectionId === id)?.name).toBe("Renamed");
    const del = await deleteRoute(new Request("http://localhost/x", { method: "DELETE", headers: { host: "localhost" } }), { params: Promise.resolve({ connectionId: id }) });
    expect(del.status).toBe(200);
    expect((await listConnections()).some((x) => x.connectionId === id)).toBe(false);
  });
});
