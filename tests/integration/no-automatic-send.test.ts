/**
 * JobSync NEVER sends e-mail automatically: zero Gmail send requests from the cron cycle, the background runner path, retries or recovery, while
 * Connection registration, importing and draft creation keep working. Real (unmocked) SENDING_ENABLED = false throughout. Nothing real is contacted.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { MEMBER_IDS } from "@/config/members";
import { createConnection } from "@/lib/google-sheets/connections-service";
import { setSheetsClientForTesting } from "@/lib/google-sheets/client";
import { resetMembersCache } from "@/lib/google-sheets/members-service";
import { invalidateTableCache } from "@/lib/google-sheets/table";
import { AutoSendDisabledError, SEND_ENDPOINT, sendDraftFor } from "@/lib/gmail/send";
import { loadOutreachConfig } from "@/lib/outreach/config";
import { attemptSend } from "@/lib/outreach/send-gate";
import { realConnectionsPort, runOutreachCycle, sendFirstThreshold, type CycleDeps } from "@/lib/outreach/run";
import { SENDING_ENABLED } from "@/lib/outreach/types";
import { createConnectionSchema } from "@/lib/validation/connections";
import { FakeSheets } from "../helpers/fake-sheets";
import { masterGrid, newOutreachSpreadsheet } from "../helpers/outreach";

let prod: FakeSheets;
let outreach: ReturnType<typeof newOutreachSpreadsheet>;
const fetchSpy = vi.fn<typeof fetch>(async () => new Response("{}", { status: 200 }));
const sendRequests = () => fetchSpy.mock.calls.filter(([u]) => String(u).includes("/send") || String(u) === SEND_ENDPOINT);

beforeEach(async () => {
  fetchSpy.mockClear();
  vi.stubGlobal("fetch", fetchSpy);
  prod = new FakeSheets().seedMembers();
  setSheetsClientForTesting(prod);
  resetMembersCache();
  invalidateTableCache();
  outreach = newOutreachSpreadsheet(masterGrid([]));
  await outreach.sheet.ensureTabs();
});
afterEach(() => {
  vi.unstubAllGlobals();
  setSheetsClientForTesting(null);
});

describe("the send switch", () => {
  it("is closed at compile time and cannot be opened by any environment variable", () => {
    expect(SENDING_ENABLED).toBe(false);
    const allOn = { OUTREACH_ENABLED: "true", OUTREACH_SPREADSHEET_ID: "x", OUTREACH_SEND_ALL_DRAFTS: "true", OUTREACH_SEND_FIRST_AT: "1", OUTREACH_SENDING_ENABLED: "true", SENDING_ENABLED: "true" } as unknown as NodeJS.ProcessEnv;
    expect(SENDING_ENABLED).toBe(false);
    expect(loadOutreachConfig(allOn).sendAllDrafts).toBe(true); // the flags exist, but only act when the (closed) gate is open
  });

  it("the only Gmail send request (sendDraftFor) refuses before any token lookup or network call", async () => {
    await expect(sendDraftFor("anni", "draft-1", fetchSpy as never)).rejects.toBeInstanceOf(AutoSendDisabledError);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("the send guard (attemptSend) refuses without touching the mailer", async () => {
    const mailer = { sendDraft: vi.fn(async () => ({ confirmedMessageId: "m1" })) };
    expect(await attemptSend({ eligible: true, reasons: [] } as never, mailer as never, "anni", "d1")).toEqual({ status: "disabled" });
    expect(mailer.sendDraft).not.toHaveBeenCalled();
  });

  it("only gmail/send.ts references Gmail's drafts.send endpoint, and nothing under src sends through messages.send", () => {
    const root = path.resolve(import.meta.dirname, "../../src");
    const files: string[] = [];
    const walk = (d: string) => fs.readdirSync(d, { withFileTypes: true }).forEach((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : /\.(ts|tsx)$/.test(e.name) && files.push(path.join(d, e.name))));
    walk(root);
    const using = (re: RegExp) => files.filter((f) => re.test(fs.readFileSync(f, "utf8"))).map((f) => path.relative(root, f).split(path.sep).join("/"));
    expect(using(/drafts\/send|SEND_ENDPOINT\b/)).toEqual(["lib/gmail/send.ts"]);
    expect(using(/messages\/send/)).toEqual([]);
  });
});

describe("the cron cycle never sends, even with every send flag on and a full draft backlog", () => {
  const cycle = (over: Partial<CycleDeps> = {}): CycleDeps => ({
    config: loadOutreachConfig({ OUTREACH_ENABLED: "true", OUTREACH_SPREADSHEET_ID: "x", OUTREACH_SEND_ALL_DRAFTS: "true", OUTREACH_SEND_FIRST_AT: "1" } as unknown as NodeJS.ProcessEnv),
    sheet: outreach.sheet,
    connections: realConnectionsPort,
    ledger: async () => new Map(),
    connected: async () => [...MEMBER_IDS],
    now: () => new Date("2026-11-06T06:00:00.000Z"),
    timezone: "Asia/Kolkata",
    ...over,
  });

  it("a send step handed to the cycle is never called; no send-first mode; drafting still runs; zero send requests", async () => {
    const send = vi.fn(async () => ({ status: "ok" as const, sent: 1, blocked: 0, needsReview: 0, failed: 0, waiting: 0, duplicatesPrevented: 0, reconciled: 0, stoppedBecause: "none" as const, errors: [] }));
    const draft = vi.fn(async () => ({ checked: 3, created: 3, remaining: 0 }));
    const savedDrafts = vi.fn(async () => 500); // far above the send-first threshold
    expect(sendFirstThreshold(cycle().config)).toBe(1);
    await createConnection("anni", createConnectionSchema.parse({ name: "Manual One", company: "Acme", email: "one@acme.example.com", roleCategory: "SDE", applyRole: "Software Engineer", status: "Not Connected" }));
    const res = await runOutreachCycle(cycle({ send: send as never, savedDrafts, draft }));
    expect(send).not.toHaveBeenCalled();
    expect(savedDrafts).not.toHaveBeenCalled(); // the send-first count is not even consulted
    expect(res.mode).toBe("normal");
    expect(res.send).toMatchObject({ status: "disabled", sent: 0 });
    expect(res.manual?.registered).toBe(1); // registering Connections still works
    expect(draft).toHaveBeenCalledTimes(1); // drafting still runs
    expect(res.drafts).toMatchObject({ created: 3 });
    expect(sendRequests()).toHaveLength(0);
  });

  it("repeated cycles (retry / recovery passes) and overlapping cycles produce zero send requests and never mark anything sent", async () => {
    const send = vi.fn();
    for (let i = 0; i < 4; i++) await runOutreachCycle(cycle({ send: send as never }));
    await Promise.all([runOutreachCycle(cycle({ send: send as never })), runOutreachCycle(cycle({ send: send as never }))]);
    expect(send).not.toHaveBeenCalled();
    expect(sendRequests()).toHaveLength(0);
    const { records } = await outreach.sheet.readTracking();
    expect(records.every((r) => r.sendStatus !== "sent" && r.processing !== "sent")).toBe(true);
  });

  it("the production wiring builds no send step while the gate is closed (source guard)", () => {
    const run = fs.readFileSync(path.resolve(import.meta.dirname, "../../src/lib/outreach/run.ts"), "utf8");
    expect(run).toContain("const gate: boolean = SENDING_ENABLED;");
    expect(run).toMatch(/\.\.\.\(gate\s*\?\s*\{\s*send: async/);
  });

  it("no Gmail call of any kind is made by the cycle itself for sent-status tracking: manual sends are intentionally NOT tracked", async () => {
    const send = vi.fn();
    const savedDrafts = vi.fn(async () => 5);
    for (let i = 0; i < 3; i++) await runOutreachCycle(cycle({ send: send as never, savedDrafts }));
    expect(fetchSpy).not.toHaveBeenCalled(); // no request at all (no drafts.list / drafts.get / messages.get / threads.get)
    expect(savedDrafts).not.toHaveBeenCalled();
    // The Gmail read helpers used only to reconcile sends are constructed solely inside the (never-built) send wiring.
    const run = fs.readFileSync(path.resolve(import.meta.dirname, "../../src/lib/outreach/run.ts"), "utf8");
    expect(run.match(/buildRealSendDeps\(/g)).toHaveLength(2); // its definition + the single call inside the gated send closure
    const gated = run.slice(run.indexOf("...(gate"));
    expect(gated).toContain("runSendStep(buildRealSendDeps(");
    expect(run.slice(0, run.indexOf("export function buildRealSendDeps"))).not.toMatch(/readDraftFor\(|reconcileDraftSend\(|inspectDraftFor\(|getDraftPresence\(/);
    expect(run.slice(run.indexOf("export function buildRealCycleDeps"), run.indexOf("...(gate"))).not.toMatch(/reconcileDraftSend|readDraftFor|inspectDraftFor|getDraftPresence/);
  });
});
