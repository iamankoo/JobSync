/**
 * The approved fixed templates and Project Keywords for the two OTHER sources of Connections, through the real drafting pipeline (mock Gmail,
 * in-memory sheets): Connections made by the Network Finder, and Connections imported from the Outreach Database (with an optional
 * ProjectKeyword column). A match replaces only the project section from the member's OWN library; no keyword / no match / no projects keeps
 * the approved template. Drafts only: nothing is ever sent. No real Gmail, Sheets or network.
 */
import { randomBytes } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

vi.mock("@/lib/auth/session", async (orig) => ({ ...(await orig<typeof import("@/lib/auth/session")>()), getSession: vi.fn() }));

import { getSession } from "@/lib/auth/session";
import { POST as addProject } from "@/app/api/profile/projects/route";
import { GET as connect } from "@/app/api/gmail/connect/route";
import { GET as callback } from "@/app/api/gmail/callback/route";
import type { MemberId } from "@/config/members";
import { GMAIL_COMPOSE_SCOPE } from "@/lib/gmail/config";
import { setSheetsClientForTesting } from "@/lib/google-sheets/client";
import { resetMembersCache } from "@/lib/google-sheets/members-service";
import { invalidateTableCache } from "@/lib/google-sheets/table";
import { SENDING_ENABLED } from "@/lib/outreach/types";
import { loadNetworkFinderConfig } from "@/lib/network-finder/config";
import type { CompanyResearcher } from "@/lib/network-finder/company-research";
import { existingConnections, existingDraftDeps, existingJobs, existingProjects } from "@/lib/network-finder/gateways";
import { createConnection } from "@/lib/google-sheets/connections-service";
import { createJob } from "@/lib/google-sheets/jobs-service";
import { createConnectionSchema } from "@/lib/validation/connections";
import { buildRealDeps } from "@/lib/network-finder/run";
import { readDraftLedger } from "@/lib/gmail/store";
import { loadOutreachConfig } from "@/lib/outreach/config";
import { realConnectionsPort, runOutreachCycle, type CycleDeps } from "@/lib/outreach/run";
import { masterGrid, masterRow, newOutreachSpreadsheet } from "../helpers/outreach";
import { runPendingDrafts, type PipelineDeps } from "@/lib/network-finder/pipeline";
import { createSheetsStores } from "@/lib/network-finder/sheets-stores";
import { FakeSheets } from "../helpers/fake-sheets";
import { unlockedCookie } from "../helpers/profile-unlock";

const MEMBERS = ["anni", "lukky", "rishii"] as const;
const as = (m: MemberId | null) => vi.mocked(getSession).mockResolvedValue(m ? { memberId: m, expiresAt: 9_999_999_999 } : null);
const idToken = (email: string) => `h.${Buffer.from(JSON.stringify({ email, email_verified: true })).toString("base64url")}.s`;

interface Draft { mailbox: MemberId; subject: string; to: string; body: string; raw: string }
function mockGoogle() {
  const drafts: Draft[] = [];
  const gmailUrls: string[] = [];
  const fn = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    if (url === "https://oauth2.googleapis.com/token") {
      const p = new URLSearchParams(String(init?.body));
      if (p.get("grant_type") === "authorization_code") {
        const who = p.get("code")!.replace("code-for-", "");
        return Response.json({ access_token: `access-${who}`, refresh_token: `refresh-${who}`, scope: `openid email ${GMAIL_COMPOSE_SCOPE}`, id_token: idToken(`${who}@gmail.example`) });
      }
      return Response.json({ access_token: p.get("refresh_token")!.replace("refresh-", "access-") });
    }
    if (url === "https://gmail.googleapis.com/gmail/v1/users/me/drafts") {
      gmailUrls.push(url);
      const who = (init?.headers as Record<string, string>).Authorization.replace("Bearer access-", "");
      const text = Buffer.from(JSON.parse(String(init?.body)).message.raw, "base64url").toString("utf8");
      const [head, b64] = text.split("\r\n\r\n");
      const header = (n: string) => new RegExp(`^${n}: (.*)$`, "mi").exec(head)?.[1]?.trim() ?? "";
      const subjectRaw = header("Subject");
      const subject = /^=\?UTF-8\?B\?(.+)\?=$/i.test(subjectRaw) ? Buffer.from(subjectRaw.replace(/^=\?UTF-8\?B\?|\?=$/gi, ""), "base64").toString("utf8") : subjectRaw;
      drafts.push({ mailbox: who as MemberId, raw: text, subject, to: header("To"), body: Buffer.from(b64.replace(/\r\n/g, ""), "base64").toString("utf8").replace(/\r\n/g, "\n").trimEnd() });
      return Response.json({ id: `draft-${drafts.length}`, message: { threadId: `thread-${drafts.length}` } });
    }
    gmailUrls.push(url);
    throw new Error(`unexpected request ${url}`);
  });
  return { fn, drafts, gmailUrls };
}

const research: CompanyResearcher = async () => ({
  website: "https://magichour.ai/",
  description: "Magic Hour is an AI video creation platform for generating and editing video with generative models.",
  pages: [{ kind: "home", url: "https://magichour.ai/", title: "Magic Hour", summary: "Magic Hour is an AI video creation platform for generating and editing video with generative models." }],
  jobs: [],
  status: "verified",
  facts: ["We build creative tools for video makers."],
});

const LIBRARIES: Record<MemberId, { name: string; category: string; description?: string; techStack?: string; keywords: string[] }[]> = {
  anni: [
    { name: "Anni Voice Desk", category: "AI/ML", description: "A phone agent that answers support calls.", techStack: "Python, FastAPI", keywords: ["Voice AI"] },
    { name: "Anni Payments API", category: "SDE", description: "A payments service with idempotent endpoints.", keywords: ["Backend Engineering"] },
  ],
  lukky: [
    { name: "Lukky Voice Desk", category: "AI/ML", description: "A speech agent for clinic bookings.", techStack: "Node.js, Twilio", keywords: ["Voice AI"] },
    { name: "Lukky Queue", category: "SDE", description: "A queue service for walk-in clinics.", keywords: ["Backend Engineering"] },
  ],
  // Rishi has NO backend project: a backend keyword must fall back to his approved SDE template
  rishii: [{ name: "Rishii Voice Desk", category: "AI/ML", description: "An automated call assistant.", techStack: "Python", keywords: ["Voice AI"] }],
};
const FIXED: Record<"AIML" | "SDE", Record<MemberId, string[]>> = {
  AIML: { anni: ["DeepLens: ", "LocoPilot: "], lukky: ["DarwixAI: ", "KodEx: "], rishii: ["CodeScout – AI Codebase Assistant: ", "HookForge: "] },
  SDE: { anni: ["EdgeFlow: ", "JobSync: "], lukky: ["Load GO — C++ API Gateway, Service Discovery & Load Balancer: ", "QueueSaathi: "], rishii: ["UnityFund: ", "HookForge: "] },
};
const ALL_LIBRARY_NAMES = Object.values(LIBRARIES).flat().map((p) => p.name);

/** A fresh world: sheet, three connected mailboxes, each member's own saved library (when asked). */
async function world(opts: { libraries: boolean }) {
  const sheets = new FakeSheets().seedMembers();
  setSheetsClientForTesting(sheets);
  resetMembersCache();
  invalidateTableCache();
  const google = mockGoogle();
  vi.stubGlobal("fetch", google.fn);
  for (const m of MEMBERS) {
    as(m);
    const start = await connect(new NextRequest("http://localhost:3000/api/gmail/connect"));
    const nonce = start.cookies.get("jobsync_gmail_oauth")!.value;
    const state = new URL(start.headers.get("location")!).searchParams.get("state")!;
    await callback(new NextRequest(`http://localhost:3000/api/gmail/callback?code=code-for-${m}&state=${encodeURIComponent(state)}`, { headers: { cookie: `jobsync_gmail_oauth=${nonce}` } }));
  }
  google.drafts.length = 0;
  google.gmailUrls.length = 0;
  if (opts.libraries) {
    for (const m of MEMBERS) {
      const cookie = await unlockedCookie(m);
      as(m);
      for (const p of LIBRARIES[m]) {
        const res = await addProject(new Request("http://localhost/api/profile/projects", { method: "POST", headers: { host: "localhost", origin: "http://localhost", "content-type": "application/json", cookie }, body: JSON.stringify(p) }));
        expect(res.status).toBe(201);
      }
    }
  }
  return { sheets, google };
}

const deps = (): PipelineDeps => {
  const stores = createSheetsStores();
  return {
    config: loadNetworkFinderConfig({ DRAFT_DELAY_MINUTES: "0", NETWORK_FINDER_ENABLED: "true", APP_TIMEZONE: "Asia/Kolkata" } as unknown as NodeJS.ProcessEnv),
    sources: [], jobSources: [], research,
    queue: stores.queue, registry: stores.registry, ledger: stores.ledger, selections: stores.selections,
    drafts: existingDraftDeps(), connections: existingConnections, jobs: existingJobs, projects: existingProjects, runState: {},
  };
};

/** Everything but the project paragraphs: must be identical whatever the project section says. */
function frame(body: string): string {
  const labels = [...Object.values(FIXED.AIML), ...Object.values(FIXED.SDE)].flat().concat(ALL_LIBRARY_NAMES.map((n) => `${n}: `));
  return body.split("\n\n").filter((p) => !labels.some((l) => p.startsWith(l))).join("\n\n");
}
const has = (body: string, labels: string[]) => labels.every((l) => body.includes(`\n\n${l}`));
const hasNone = (body: string, labels: string[]) => labels.every((l) => !body.includes(`\n\n${l}`));

beforeEach(() => {
  vi.stubEnv("GOOGLE_OAUTH_CLIENT_ID", "test-client.apps.googleusercontent.com");
  vi.stubEnv("GOOGLE_OAUTH_CLIENT_SECRET", "test-client-secret");
  vi.stubEnv("GOOGLE_OAUTH_REDIRECT_URI", "http://localhost:3000/api/gmail/callback");
  vi.stubEnv("GMAIL_TOKEN_ENCRYPTION_KEY", randomBytes(32).toString("base64"));
  vi.stubEnv("NEMOTRON_API_KEY", "");
});
afterEach(() => {
  setSheetsClientForTesting(null);
  vi.mocked(getSession).mockReset();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

// ---------------------------------------------------------------------------------------------------------------------------------------
describe("Network Finder-generated Connections", () => {
  /** A Connection exactly as the Network Finder saves it ("Source: Network Finder" notes), for a company that has an open Jobs row. */
  async function run(opts: { keyword?: string; libraries: boolean }) {
    const w = await world({ libraries: opts.libraries });
    await createJob("anni", { company: "Magic Hour AI", jobRole: "Machine Learning Engineer", jobType: "Full-time", location: "Remote", workMode: "Remote", jobUrl: "https://boards.greenhouse.io/magichour/jobs/1", description: "Build video generation models in Python." }, new Date(), { notify: false });
    const created = await createConnection("anni", createConnectionSchema.parse({
      name: "Dana Lee", role: "Talent Partner", company: "Magic Hour AI", companyUrl: "https://magichour.ai", email: "dana@magichour.example", status: "Not Connected",
      notes: "Source: Network Finder (test)\nFound on the company's team page.", ...(opts.keyword ? { projectKeyword: opts.keyword } : {}),
    }));
    const result = await runPendingDrafts(deps(), { limit: 10 });
    const by = Object.fromEntries(w.google.drafts.map((d) => [d.mailbox, d])) as Record<MemberId, Draft>;
    return { ...w, result, by, created, ledger: w.sheets.dataRows("NF_Drafts").map((r) => [r[1], r[7]]) };
  }

  it("is drafted from each member's approved template for the opening's role (AI/ML here), with the library untouched when there is no keyword", async () => {
    const r = await run({ libraries: true });
    expect(r.result).toMatchObject({ checked: 1, created: 3 });
    for (const m of MEMBERS) {
      const d = r.by[m];
      expect(d.subject).toBe("Application for Machine Learning Engineer at Magic Hour AI");
      expect(d.body.startsWith("Hi Dana,\n\n")).toBe(true);
      expect(has(d.body, FIXED.AIML[m]), m).toBe(true);
      for (const n of ALL_LIBRARY_NAMES) expect(d.body).not.toContain(n);
    }
    expect(r.google.gmailUrls.every((u) => u === "https://gmail.googleapis.com/gmail/v1/users/me/drafts")).toBe(true);
    expect(SENDING_ENABLED).toBe(false);
  });

  it("a ProjectKeyword on the Connection replaces only the project section, from each member's OWN library", async () => {
    const plain = await run({ libraries: true });
    const keyed = await run({ libraries: true, keyword: "Voice AI" });
    expect(keyed.result).toMatchObject({ checked: 1, created: 3 });
    for (const m of MEMBERS) {
      const d = keyed.by[m];
      expect(d.body).toContain(`\n\n${LIBRARIES[m][0].name}: ${LIBRARIES[m][0].description}`);
      expect((hasNone(d.body, [FIXED.AIML[m][0]]) && has(d.body, [FIXED.AIML[m][1]]))).toBe(true);
      for (const o of MEMBERS.filter((x) => x !== m)) for (const p of LIBRARIES[o]) expect(d.body).not.toContain(p.name);
      expect(frame(d.body)).toBe(frame(plain.by[m].body));
      expect(d.subject).toBe(plain.by[m].subject);
    }
    expect(keyed.ledger.find((x) => x[0] === "anni")![1]).toMatch(/projects: Anni Voice Desk/);
  });

  it("a keyword nothing matches, or members with no saved projects: the approved template exactly", async () => {
    const plain = await run({ libraries: true });
    const noMatch = await run({ libraries: true, keyword: "Quantum Computing" });
    const noLibrary = await run({ libraries: false, keyword: "Voice AI" });
    for (const m of MEMBERS) {
      expect(noMatch.by[m].body).toBe(plain.by[m].body);
      expect(noLibrary.by[m].body).toBe(plain.by[m].body);
    }
  });

  it("production wiring: the real drafting deps read the member's library through the member-scoped reader", () => {
    expect(buildRealDeps(loadNetworkFinderConfig({} as unknown as NodeJS.ProcessEnv), {} as unknown as NodeJS.ProcessEnv).projects).toBe(existingProjects);
  });
});

// ---------------------------------------------------------------------------------------------------------------------------------------
describe("Outreach-imported Connections (Outreach Database -> Connections -> drafts)", () => {
  const IMPORTS = [
    { email: "ai@acme.example.com", person: "Ava Ray", company: "Acme Robotics", role: "AI Engineer", keyword: "Voice AI", category: "AIML" as const, expect: "match" },
    { email: "sw@bolt.example.com", person: "Ben Ode", company: "Bolt Software", role: "Software Engineer", keyword: "Backend Engineering", category: "SDE" as const, expect: "match" },
    { email: "nm@carbon.example.com", person: "Cy Dunn", company: "Carbon Labs", role: "Software Engineer", keyword: "Quantum Computing", category: "SDE" as const, expect: "fixed" },
    { email: "nk@dune.example.com", person: "Di Ewe", company: "Dune Works", role: "AI Engineer", keyword: "", category: "AIML" as const, expect: "fixed" },
  ];

  async function importAndDraft(libraries: boolean) {
    const w = await world({ libraries });
    const base = masterGrid(IMPORTS.map((c) => masterRow({ PersonEmail: c.email, PersonName: c.person, CompanyName: c.company, PrimaryRoleCategory: c.role, RoleBasis: "company-inferred" })));
    // an OPTIONAL extra column, exactly as an Outreach Database that carries Project Keywords would have it
    const grid = base.map((row, i) => [...row, i === 0 ? "ProjectKeyword" : IMPORTS[i - 1].keyword]);
    const outreach = newOutreachSpreadsheet(grid);
    const cycle = (): CycleDeps => ({
      config: loadOutreachConfig({ OUTREACH_ENABLED: "true", OUTREACH_SPREADSHEET_ID: "outreach-test" } as unknown as NodeJS.ProcessEnv),
      sheet: outreach.sheet,
      connections: realConnectionsPort,
      ledger: async () => new Map([...(await readDraftLedger({ fresh: true })).entries()].map(([k, v]) => [k, { status: v.status, detail: v.detail }])),
      connected: async () => MEMBERS.filter(() => true),
      draft: async (limit) => runPendingDrafts(deps(), { limit }),
      now: () => new Date("2026-11-05T05:00:00.000Z"),
      timezone: "Asia/Kolkata",
    });
    const first = await runOutreachCycle(cycle());
    expect(first.errors).toEqual([]);
    expect(first.import).toMatchObject({ importedThisRun: 4 });
    for (let i = 0; i < 4; i++) await runOutreachCycle(cycle()); // drafting is bounded per call
    const to = (email: string) => Object.fromEntries(w.google.drafts.filter((d) => d.to === email).map((d) => [d.mailbox, d])) as Record<MemberId, Draft>;
    return { ...w, to };
  }

  it("the keyword column is imported into the Connection and drafting uses each member's template and library", async () => {
    const r = await importAndDraft(true);
    expect(r.google.drafts).toHaveLength(12);
    // stored on the imported Connections (column Q)
    const stored = r.sheets.dataRows("Connections").map((x) => [x[12], x[16]]).sort();
    expect(stored.map((x) => x[1]).sort()).toEqual(["", "Backend Engineering", "Quantum Computing", "Voice AI"].sort().map((x) => x));
    for (const c of IMPORTS) {
      const d = r.to(c.email);
      for (const m of MEMBERS) {
        expect(d[m].body.startsWith(`Hi ${c.person.split(" ")[0]},\n\n`), `${c.email} ${m}`).toBe(true);
        expect(d[m].subject).toBe(`Application for ${c.role} at ${c.company}`);
        expect(d[m].body).toContain(`\n${m === "anni" ? "Aniket Raj" : m === "lukky" ? "Lakshya Singh" : "Rishi Raj"}\n`);
      }
    }
  });

  it("AI/ML role + matching keyword: each member's own matching project replaces the AI/ML projects only", async () => {
    const r = await importAndDraft(true);
    const plain = (await importAndDraft(false)).to("ai@acme.example.com");
    const d = r.to("ai@acme.example.com");
    for (const m of MEMBERS) {
      expect(d[m].body).toContain(`\n\n${LIBRARIES[m][0].name}: ${LIBRARIES[m][0].description}`);
      expect((hasNone(d[m].body, [FIXED.AIML[m][0]]) && has(d[m].body, [FIXED.AIML[m][1]]))).toBe(true);
      for (const o of MEMBERS.filter((x) => x !== m)) for (const p of LIBRARIES[o]) expect(d[m].body).not.toContain(p.name);
      expect(frame(d[m].body)).toBe(frame(plain[m].body));
    }
  });

  it("SDE role + matching keyword: the SDE section is rewritten where the member has a matching project, and falls back where not (Rishi)", async () => {
    const d = (await importAndDraft(true)).to("sw@bolt.example.com");
    // Aniket (purpose matcher): "Backend Engineering" is a technology word, so his Payments API does not replace EdgeFlow; the approved template stands.
    expect(d.anni.body).not.toContain("Anni Payments API");
    expect(has(d.anni.body, FIXED.SDE.anni)).toBe(true);
    expect(d.lukky.body).toContain("\n\nLukky Queue: A queue service for walk-in clinics.");
    expect((hasNone(d.lukky.body, [FIXED.SDE.lukky[0]]) && has(d.lukky.body, [FIXED.SDE.lukky[1]]))).toBe(true);
    // Rishi has no backend project: his approved SDE template stands, unchanged
    expect(has(d.rishii.body, FIXED.SDE.rishii)).toBe(true);
    expect(d.rishii.body).not.toContain("Voice Desk");
  });

  it("no match, or no keyword: every member's fixed template as approved; and nothing at all changes without saved projects", async () => {
    const withLib = await importAndDraft(true);
    const noLib = await importAndDraft(false);
    for (const c of IMPORTS.filter((x) => x.expect === "fixed")) {
      for (const m of MEMBERS) {
        expect(has(withLib.to(c.email)[m].body, FIXED[c.category][m]), `${c.email} ${m}`).toBe(true);
        expect(withLib.to(c.email)[m].body).toBe(noLib.to(c.email)[m].body);
      }
    }
    // an empty library: even the matching keywords leave the fixed templates
    for (const c of IMPORTS) for (const m of MEMBERS) expect(has(noLib.to(c.email)[m].body, FIXED[c.category][m]), `${c.email} ${m}`).toBe(true);
    expect(SENDING_ENABLED).toBe(false);
    expect(noLib.google.gmailUrls.every((u) => u === "https://gmail.googleapis.com/gmail/v1/users/me/drafts")).toBe(true);
  });
});
