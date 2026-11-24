/**
 * The Drafts page data path: its independent reads run TOGETHER, and the Send Ledger (2 MB) is cached for 10 minutes while sending is disabled, with the
 * cache dropped at once by any write this process makes to that ledger. In-memory sheets with a read log; no network.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const ledgerReads = vi.fn();
vi.mock("@/lib/outreach/run", () => ({
  openOutreachSheet: () => ({
    readSendLedger: async () => {
      ledgerReads();
      await new Promise((r) => setTimeout(r, 40));
      return { records: [{ member: "anni", sendKey: "a@x.example", connectionId: "conn_a", status: "sent", gmailMessageId: "m1" }] };
    },
  }),
}));

import { draftsWithSent } from "@/lib/gmail/sent-counter";
import { setSheetsClientForTesting } from "@/lib/google-sheets/client";
import { invalidateTableCache, setTableCacheTtlForTesting } from "@/lib/google-sheets/table";
import { bumpSendLedgerVersion, sendLedgerVersion } from "@/lib/outreach/send-ledger-version";
import { SENDING_ENABLED } from "@/lib/outreach/types";
import { newOutreachSpreadsheet, masterGrid } from "../helpers/outreach";
import { FakeSheets } from "../helpers/fake-sheets";

let fake: FakeSheets;
let log: { tab: string; start: number; end: number }[];
const at = new Date(Date.UTC(2026, 10, 24, 10, 0)).toISOString();

beforeEach(() => {
  process.env.OUTREACH_SPREADSHEET_ID = "outreach-test";
  fake = new FakeSheets().seedMembers();
  fake.rows("Connections").push(["conn_a", "anni", "John", "Acme", "Head", "", "", "", "", "Not Connected", at, at, "john@acme.example"]);
  fake.rows("NF_Drafts").push(["contact:conn_a:anni", "anni", "contact", "conn_a", "gd1", "created", at, "", "t1", ""]);
  log = [];
  setSheetsClientForTesting({
    getValues: async (r) => {
      const entry = { tab: r.split("!")[0].replace(/'/g, ""), start: Date.now(), end: 0 };
      log.push(entry);
      await new Promise((res) => setTimeout(res, 60)); // each Sheets read takes 60 ms
      entry.end = Date.now();
      return fake.getValues(r);
    },
    appendValues: (r, v) => fake.appendValues(r, v),
    updateValues: (r, v) => fake.updateValues(r, v),
    deleteRows: (t, rows) => fake.deleteRows(t, rows),
  });
  setTableCacheTtlForTesting(0);
  invalidateTableCache();
  bumpSendLedgerVersion(); // forget any cached ledger from a previous test
  ledgerReads.mockClear();
});
afterEach(() => {
  setSheetsClientForTesting(null);
  setTableCacheTtlForTesting(null);
  vi.useRealTimers();
  delete process.env.OUTREACH_SPREADSHEET_ID;
});

describe("Drafts page reads run together", () => {
  it("the draft ledger and Connections reads overlap (neither waits for the other or for the Send Ledger)", async () => {
    const t = Date.now();
    const list = await draftsWithSent("anni");
    const elapsed = Date.now() - t;
    const ledger = log.find((l) => l.tab === "NF_Drafts")!;
    const conns = log.find((l) => l.tab === "Connections")!;
    expect(ledger && conns).toBeTruthy();
    expect(conns.start).toBeLessThan(ledger.end); // Connections was requested before the ledger read finished
    expect(elapsed).toBeLessThan(150); // one after another would be at least 160 ms (ledger 60 + connections 60 + send ledger 40)
    expect(list).toMatchObject({ setUp: true, drafted: 0, sent: 1 }); // the confirmed send turns conn_a's draft into Sent, exactly as before
    expect(list.items).toEqual([expect.objectContaining({ company: "Acme", person: "John", status: "Sent" })]);
  });
});

describe("Send Ledger cache (sending is disabled)", () => {
  it("sending really is disabled in this build (the cache window below only applies then)", () => {
    expect(SENDING_ENABLED as boolean).toBe(false);
  });

  it("a second view within 10 minutes does not re-read the 2 MB ledger", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-11-24T10:00:00Z"));
    await draftsWithSent("anni");
    vi.setSystemTime(new Date("2026-11-24T10:09:00Z"));
    await draftsWithSent("anni");
    expect(ledgerReads).toHaveBeenCalledTimes(1);
  });

  it("it is re-read once the 10 minutes are over", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-11-24T10:00:00Z"));
    await draftsWithSent("anni");
    vi.setSystemTime(new Date("2026-11-24T10:10:01Z"));
    await draftsWithSent("anni");
    expect(ledgerReads).toHaveBeenCalledTimes(2);
  });

  it("any write to the Send Ledger from this process drops the cache at once", async () => {
    await draftsWithSent("anni");
    const out = newOutreachSpreadsheet(masterGrid([]));
    const before = sendLedgerVersion();
    const rec = { sendKey: "b@x.example", contactId: "c1", claimId: "claim-1", status: "claimed", member: "anni", gmailAccount: "", connectionId: "conn_b", company: "B", role: "", resumeFile: "", resumeSha256: "", resumeBytes: 0, draftId: "", threadId: "", gmailMessageId: "", wordCount: 0, attempts: 0, notBefore: "", sentAt: "", sentDay: "", reason: "", history: "", createdAt: at, updatedAt: at, row: 2 };
    await out.sheet.appendSendRecord(rec as never, 2).catch(() => undefined); // the append happens; the read-back may fail in this tiny fake
    expect(sendLedgerVersion()).toBeGreaterThan(before);
    await draftsWithSent("anni");
    expect(ledgerReads).toHaveBeenCalledTimes(2);
    const mid = sendLedgerVersion();
    await out.sheet.updateSendRecord({ ...rec, row: 2 } as never).catch(() => undefined);
    expect(sendLedgerVersion()).toBeGreaterThan(mid);
  });
});
