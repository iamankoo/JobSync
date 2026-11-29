/**
 * Project Library + Connection Project Keywords drive the PROJECT SECTION of each member's approved fixed template, through the real drafting
 * pipeline (mock Gmail, in-memory sheet). No keyword / no match / no projects = the fixed template as approved; a match replaces only the
 * project section from that member's OWN saved projects. Drafts only: nothing is ever sent. No real Gmail, Sheets or network.
 */
import { randomBytes } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

vi.mock("@/lib/auth/session", async (orig) => ({ ...(await orig<typeof import("@/lib/auth/session")>()), getSession: vi.fn() }));

import { getSession } from "@/lib/auth/session";
import { POST as addConnection } from "@/app/api/connections/route";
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

const FORM = { name: "Priya Nair", role: "Engineering Manager", email: "priya@magichour.example", company: "Magic Hour AI", companyUrl: "https://magichour.ai", roleCategory: "AI/ML", applyRole: "Machine Learning Engineer" };

/** Each member's OWN library: distinct names, so a mix-up between members is visible. */
const LIBRARIES: Record<MemberId, { name: string; category: string; description?: string; techStack?: string; context?: string; keywords: string[] }[]> = {
  anni: [
    { name: "Anni Voice Desk", category: "AI/ML", description: "A phone agent that answers support calls.", techStack: "Python, FastAPI", context: "Built the call flow. Added retries for dropped calls. Demoed it on video tools for creators.", keywords: ["Voice AI", "Agentic AI"] },
    { name: "Anni DocuChat", category: "AI/ML", description: "Chat over PDF documents with citations.", techStack: "Next.js, pgvector", keywords: ["RAG", "LLM"] },
    { name: "Anni Payments API", category: "SDE", description: "A payments service.", keywords: ["Backend Engineering"] },
  ],
  lukky: [
    { name: "Lukky Voice Desk", category: "AI/ML", description: "A speech agent for clinic bookings.", techStack: "Node.js, Twilio", keywords: ["Voice AI"] },
    { name: "Lukky Queue", category: "SDE", description: "A queue service.", keywords: ["Backend Engineering"] },
  ],
  rishii: [{ name: "Rishii Voice Desk", category: "AI/ML", description: "An automated call assistant.", techStack: "Python", keywords: ["Voice AI"] }],
};
const FIXED_LABELS: Record<MemberId, string[]> = {
  anni: ["DeepLens", "LocoPilot"],
  lukky: ["DarwixAI", "KodEx"],
  rishii: ["CodeScout – AI Codebase Assistant", "HookForge"],
};

/** A fresh world (sheet, three connected mailboxes), libraries for the chosen members, the connection added, one drafting run. */
async function scenario(opts: { keyword?: string; libraryFor?: readonly MemberId[] }) {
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
  for (const m of opts.libraryFor ?? []) {
    const cookie = await unlockedCookie(m);
    as(m);
    for (const p of LIBRARIES[m]) {
      const res = await addProject(new Request("http://localhost/api/profile/projects", { method: "POST", headers: { host: "localhost", origin: "http://localhost", "content-type": "application/json", cookie }, body: JSON.stringify(p) }));
      expect(res.status).toBe(201);
    }
  }
  as("lukky");
  const added = await addConnection(new Request("http://localhost/api/connections", { method: "POST", headers: { host: "localhost", origin: "http://localhost", "content-type": "application/json" }, body: JSON.stringify({ ...FORM, ...(opts.keyword ? { projectKeyword: opts.keyword } : {}) }) }));
  expect(added.status).toBe(201);
  const stores = createSheetsStores();
  const deps: PipelineDeps = {
    config: loadNetworkFinderConfig({ DRAFT_DELAY_MINUTES: "0", NETWORK_FINDER_ENABLED: "true", APP_TIMEZONE: "Asia/Kolkata" } as unknown as NodeJS.ProcessEnv),
    sources: [], jobSources: [], research,
    queue: stores.queue, registry: stores.registry, ledger: stores.ledger, selections: stores.selections,
    drafts: existingDraftDeps(), connections: existingConnections, jobs: existingJobs, projects: existingProjects, runState: {},
  };
  const result = await runPendingDrafts(deps, { limit: 10 });
  const byMember = Object.fromEntries(google.drafts.map((d) => [d.mailbox, d])) as Record<MemberId, Draft>;
  const ledger = sheets.dataRows("NF_Drafts").map((r) => [r[1], r[5], r[7]]);
  return { result, google, byMember, ledger, sheets };
}

/** The e-mail with its project paragraphs removed: what must stay identical whatever the project section says. */
function withoutProjects(m: MemberId, body: string): string {
  const names = [...FIXED_LABELS[m], ...LIBRARIES[m].map((p) => p.name)];
  return body.split("\n\n").filter((para) => !names.some((n) => para.startsWith(`${n}:`))).join("\n\n");
}
const attachmentNames = (raw: string) => [...raw.matchAll(/filename="?([^"\r\n;]+)"?/gi)].map((x) => x[1]);

beforeEach(() => {
  vi.stubEnv("GOOGLE_OAUTH_CLIENT_ID", "test-client.apps.googleusercontent.com");
  vi.stubEnv("GOOGLE_OAUTH_CLIENT_SECRET", "test-client-secret");
  vi.stubEnv("GOOGLE_OAUTH_REDIRECT_URI", "http://localhost:3000/api/gmail/callback");
  vi.stubEnv("GMAIL_TOKEN_ENCRYPTION_KEY", randomBytes(32).toString("base64"));
  vi.stubEnv("NEMOTRON_API_KEY", ""); // the built-in deterministic writer
});
afterEach(() => {
  setSheetsClientForTesting(null);
  vi.mocked(getSession).mockReset();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("Project Keywords choose the project section of the member's approved template (real drafting pipeline, mock Gmail, in-memory sheet)", () => {
  it("no keyword: every member's fixed template as approved, even though each has a saved project library", async () => {
    const r = await scenario({ libraryFor: MEMBERS });
    expect(r.result).toMatchObject({ checked: 1, created: 3 });
    for (const m of MEMBERS) {
      const d = r.byMember[m];
      expect(d.subject).toBe("Application for Machine Learning Engineer at Magic Hour AI");
      expect(d.body.startsWith("Hi Priya,\n\n")).toBe(true);
      for (const label of FIXED_LABELS[m]) expect(d.body).toContain(`${label}: `);
      for (const p of LIBRARIES[m]) expect(d.body).not.toContain(p.name);
      expect(d.body).toContain("Magic Hour AI");
      expect(d.body).toContain("its work as an AI video creation platform for generating and editing video with generative models");
    }
    // the connection's AI/ML role picks each member's AI/ML template
    expect(r.byMember.anni.body).toContain("LocoPilot: Engineered an autonomous multi-agent AI software engineer");
    expect(r.byMember.lukky.body).toContain("KodEx: Developed a software engineering agent using LangGraph and FastAPI");
    expect(r.byMember.rishii.body).toContain("HookForge: Developed a webhook debugging platform integrating Gemini API");
  });

  it("a matching keyword replaces ONLY the project section, from that member's OWN saved projects", async () => {
    const plain = await scenario({ libraryFor: MEMBERS });
    const keyed = await scenario({ keyword: "Voice AI", libraryFor: MEMBERS });
    expect(keyed.result).toMatchObject({ checked: 1, created: 3 });
    for (const m of MEMBERS) {
      const d = keyed.byMember[m];
      // the member's own matching project is presented, written only from what they saved
      expect(d.body).toContain(`${LIBRARIES[m][0].name}: `);
      expect(d.body).not.toContain(`${FIXED_LABELS[m][0]}: `); // the approved FIRST project is replaced
      // never another member's project
      for (const o of MEMBERS.filter((x) => x !== m)) for (const p of LIBRARIES[o]) expect(d.body).not.toContain(p.name);
      // everything outside the project section is byte-identical to the keyword-less draft, subject included
      expect(withoutProjects(m, d.body)).toBe(withoutProjects(m, plain.byMember[m].body));
      expect(d.subject).toBe(plain.byMember[m].subject);
      expect(d.to).toBe(plain.byMember[m].to);
      expect(attachmentNames(d.raw)).toEqual(attachmentNames(plain.byMember[m].raw));
    }
    // the saved Description is used verbatim: no TechStack, no Context
    for (const never of ["Node.js, Twilio", "Built with", "Demoed it on video tools"]) for (const m of MEMBERS) expect(keyed.byMember[m].body, never).not.toContain(never);
    // ONE matching library project: the template's own supporting project stays
    expect(keyed.byMember.lukky.body).toContain("\n\nKodEx: ");
    expect(keyed.byMember.rishii.body).toContain("\n\nHookForge: ");
    // Aniket uses the purpose matcher: Voice Desk wins the first slot (voice is a clear purpose match) and the approved LocoPilot stays;
    // DocuChat has no voice evidence, so it is not forced in.
    expect(keyed.byMember.anni.body).toContain("\n\nLocoPilot: ");
    expect(keyed.byMember.anni.body).not.toContain("Anni DocuChat");
  });

  it("a keyword with no suitable saved project keeps the fixed template exactly", async () => {
    const plain = await scenario({ libraryFor: MEMBERS });
    const keyed = await scenario({ keyword: "Quantum Computing", libraryFor: MEMBERS });
    for (const m of MEMBERS) expect(keyed.byMember[m].body).toBe(plain.byMember[m].body);
    expect(keyed.ledger.every((r) => /^projects: fixed template/.test(String(r[2]).replace(/^.*?projects:/, "projects:")))).toBe(true);
  });

  it("a keyword but an empty Project Library (no MemberProjects tab content at all) keeps the fixed template", async () => {
    const plain = await scenario({});
    const keyed = await scenario({ keyword: "Voice AI" });
    for (const m of MEMBERS) expect(keyed.byMember[m].body).toBe(plain.byMember[m].body);
  });

  it("member isolation: only a member who has matching projects gets a rewritten section; the others keep their fixed template", async () => {
    const plain = await scenario({});
    const keyed = await scenario({ keyword: "Voice AI", libraryFor: ["lukky"] });
    expect(keyed.byMember.lukky.body).toContain("Lukky Voice Desk: ");
    expect(keyed.byMember.anni.body).toBe(plain.byMember.anni.body);
    expect(keyed.byMember.rishii.body).toBe(plain.byMember.rishii.body);
    for (const m of ["anni", "rishii"] as const) expect(keyed.byMember[m].body).not.toContain("Lukky");
  });

  it("member keyword tags: '[lukky] Voice AI' steers only Lakshya's draft; Aniket's and Rishi's keep the approved template", async () => {
    const plain = await scenario({ libraryFor: MEMBERS });
    const tagged = await scenario({ keyword: "[lukky] Voice AI", libraryFor: MEMBERS });
    expect(tagged.result).toMatchObject({ checked: 1, created: 3 });
    expect(tagged.byMember.lukky.body).toContain("Lukky Voice Desk: ");
    expect(tagged.byMember.anni.body).toBe(plain.byMember.anni.body);
    expect(tagged.byMember.rishii.body).toBe(plain.byMember.rishii.body);
    const both = await scenario({ keyword: "[anni] Voice AI [lukky] Voice AI", libraryFor: MEMBERS });
    expect(both.byMember.anni.body).toContain("Anni Voice Desk: ");
    expect(both.byMember.rishii.body).toBe(plain.byMember.rishii.body);
  });

  it("the choice is recorded with the draft (ledger note), and nothing is sent", async () => {
    const r = await scenario({ keyword: "Voice AI", libraryFor: MEMBERS });
    expect(r.ledger.find((x) => x[0] === "anni")![2]).toMatch(/projects: Anni Voice Desk \+ LocoPilot \(from keyword "Voice AI"\)/);
    expect(r.google.gmailUrls).toHaveLength(3);
    expect(r.google.gmailUrls.every((u) => u === "https://gmail.googleapis.com/gmail/v1/users/me/drafts")).toBe(true);
    expect(SENDING_ENABLED).toBe(false);
  });

  it("the keyword and the saved projects stay stored (drafting consumed nothing)", async () => {
    const r = await scenario({ keyword: "Voice AI", libraryFor: MEMBERS });
    expect(r.sheets.dataRows("Connections")[0][16]).toBe("Voice AI");
    expect(r.sheets.dataRows("MemberProjects")).toHaveLength(6);
  });
});
