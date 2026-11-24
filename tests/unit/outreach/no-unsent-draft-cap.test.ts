/**
 * Regression: JobSync NO LONGER has any limit on how many unsent drafts a member's Gmail may hold. Drafting continues for Anni, Lukky and Rishii
 * whatever is already waiting (100, 150, 500, 1,000+), never reads or depends on a Gmail unsent-draft count, still never creates a duplicate, and
 * still never sends. Pure mocks: nothing real is contacted.
 */
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { MEMBER_IDS, type MemberId } from "@/config/members";
import { distributeDrafts } from "@/lib/network-finder/draft-fanout";
import * as draftBacklog from "@/lib/gmail/draft-backlog";

type Entry = { status: string };
function harness(waiting: Record<MemberId, number>) {
  const ledger = new Map<string, Entry>();
  const created: { memberId: MemberId; to?: string }[] = [];
  const deps = {
    createDraft: vi.fn(async (memberId: MemberId, msg: { to?: string }) => {
      created.push({ memberId, ...(msg.to ? { to: msg.to } : {}) });
      return { status: "created" as const, draftId: `d${created.length}` };
    }),
    isConnected: async () => true,
    compose: async (memberId: MemberId) => ({ subject: `Hello ${memberId}`, body: "Body" }),
    ledger: {
      get: async (key: string) => ledger.get(key),
      record: async (e: { draftKey: string; status: string }) => void ledger.set(e.draftKey, { status: e.status }),
    },
  };
  return { deps, ledger, created, waiting };
}

const COUNTS = [99, 100, 101, 150, 500, 1000, 5000];

describe("no unsent-draft cap", () => {
  for (const n of COUNTS) {
    for (const m of MEMBER_IDS) {
      it(`${n} unsent drafts already in ${m}'s Gmail: all three members still get their draft`, async () => {
        const h = harness({ anni: 0, lukky: 0, rishii: 0, [m]: n });
        const out = await distributeDrafts({ type: "contact", id: "c1", to: "pat@example.com" }, h.deps);
        expect(out.map((o) => `${o.memberId}:${o.result}`)).toEqual(["anni:created", "lukky:created", "rishii:created"]);
        expect(h.created.map((c) => c.memberId).sort()).toEqual(["anni", "lukky", "rishii"]);
      });
    }
  }

  it("every member at 100, 150 and 500+ at once changes nothing", async () => {
    for (const n of [100, 150, 500, 2000]) {
      const h = harness({ anni: n, lukky: n, rishii: n });
      const out = await distributeDrafts({ type: "contact", id: `c${n}`, to: "x@example.com" }, h.deps);
      expect(out.every((o) => o.result === "created")).toBe(true);
    }
  });

  it("duplicate protection is unchanged: a second pass for the same Connection creates nothing", async () => {
    const h = harness({ anni: 700, lukky: 700, rishii: 700 });
    await distributeDrafts({ type: "contact", id: "c1", to: "pat@example.com" }, h.deps);
    const again = await distributeDrafts({ type: "contact", id: "c1", to: "pat@example.com" }, h.deps);
    expect(again.every((o) => o.result === "already_drafted")).toBe(true);
    expect(h.created).toHaveLength(3);
  });

  it("the draft-backlog module no longer exports any gate, count or limit (only the send step's read-only presence listing remains)", () => {
    const names = Object.keys(draftBacklog).sort();
    expect(names).not.toContain("DRAFT_BACKLOG_LIMIT");
    expect(names).not.toContain("createBacklogGate");
    expect(names).not.toContain("getDraftBacklogGate");
    expect(names).not.toContain("countPendingGmailDrafts");
    expect(names).not.toContain("realBacklogPorts");
  });

  it("no drafting source file refers to a backlog gate or a draft-count limit", () => {
    const root = path.resolve(__dirname, "..", "..", "..", "src");
    const files = ["lib/network-finder/draft-fanout.ts", "lib/network-finder/pipeline.ts", "lib/network-finder/gateways.ts", "lib/outreach/run.ts"];
    for (const f of files) {
      const text = fs.readFileSync(path.join(root, f), "utf8");
      expect(text, f).not.toMatch(/BacklogGate|paused_backlog|DRAFT_BACKLOG_LIMIT|countPendingGmailDrafts/);
    }
  });
});

/** Structural guards kept from the removed gate's test file: they protect the drafting path itself, not the cap. */
describe("structure: where drafts can be created", () => {
  const root = path.resolve(__dirname, "..", "..", "..", "src");
  const walk = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name)) : /\.(ts|tsx)$/.test(e.name) ? [path.join(dir, e.name)] : []));
  const files = walk(root);
  const using = (re: RegExp) => files.filter((f) => re.test(fs.readFileSync(f, "utf8"))).map((f) => path.relative(root, f).split(path.sep).join("/")).sort();

  it("Gmail draft creation (drafts.create) is only reachable from the Network Finder draft wiring", () => {
    expect(using(/\bcreateDraftFor\b/)).toEqual(["lib/gmail/drafts.ts", "lib/network-finder/gateways.ts"]);
  });

  it("distributeDrafts (the three-member fan-out) is called from exactly one place", () => {
    expect(using(/\bdistributeDrafts\(/)).toEqual(["lib/network-finder/draft-fanout.ts", "lib/network-finder/pipeline.ts"]);
    expect(fs.readFileSync(path.join(root, "lib/network-finder/pipeline.ts"), "utf8").match(/distributeDrafts\(/g)).toHaveLength(1);
  });

  it("the production drafting wiring is used by the Network Finder run (which the Outreach cycle also uses)", () => {
    expect(using(/existingDraftDeps\(\)/).filter((f) => f !== "lib/network-finder/gateways.ts")).toEqual(["lib/network-finder/run.ts"]);
    expect(fs.readFileSync(path.join(root, "lib/network-finder/run.ts"), "utf8")).toContain("drafts: existingDraftDeps()");
  });

  it("the Gmail Drafts listing module reads Master Contacts nowhere and only ever sends a GET", () => {
    const gate = fs.readFileSync(path.join(root, "lib/gmail/draft-backlog.ts"), "utf8");
    const code = gate.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
    expect(code).not.toMatch(/readMaster|Master Contacts|MASTER_TAB|OutreachSheet/);
    expect(gate.match(/method: "/g) ?? []).toHaveLength(1);
    expect(gate).toContain('method: "GET"');
    expect(gate).not.toMatch(/method: "(POST|PUT|PATCH|DELETE)"/);
  });
});
