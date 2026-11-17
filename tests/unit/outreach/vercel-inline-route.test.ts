/**
 * The Vercel cron endpoint: authenticates, answers 202 at once and runs ONE bounded cycle as after() work. Only on Vercel; never a second runner elsewhere.
 * `after` and the cycle are stubbed: no Google, Gmail or network calls.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";

const afterMock = vi.fn((cb: () => unknown) => void cb());
const cycle = vi.fn(async () => ({ status: "completed" as const }));
vi.mock("next/server", () => ({ after: (cb: () => unknown) => afterMock(cb) }));
vi.mock("@/lib/outreach/background", () => ({ runOutreachInBackground: () => cycle(), HARD_STOP_MS: 110_000 }));

import { GET, maxDuration } from "@/app/api/cron/outreach-inline/route";
import { HARD_STOP_MS } from "@/lib/outreach/background";

const SECRET = "test-secret-value";
const req = (auth?: string) => new Request("https://x.test/api/cron/outreach-inline", { headers: auth ? { authorization: auth } : {} });
const env = (o: Record<string, string | undefined>) => { for (const [k, v] of Object.entries(o)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } };

beforeEach(() => {
  afterMock.mockClear();
  cycle.mockClear();
  env({ VERCEL: "1", OUTREACH_CRON_SECRET: SECRET, OUTREACH_ENABLED: "true", OUTREACH_SPREADSHEET_ID: "outreach-test" });
});
afterEach(() => env({ VERCEL: undefined, OUTREACH_CRON_SECRET: undefined, OUTREACH_ENABLED: undefined, OUTREACH_SPREADSHEET_ID: undefined }));

describe("GET /api/cron/outreach-inline", () => {
  it("answers 202 at once and schedules exactly ONE cycle as after() work", async () => {
    const t0 = Date.now();
    const res = await GET(req(`Bearer ${SECRET}`));
    expect(Date.now() - t0).toBeLessThan(1000);
    expect(res.status).toBe(202);
    expect(await res.json()).toEqual({ data: { accepted: true } });
    expect(afterMock).toHaveBeenCalledTimes(1);
    expect(cycle).toHaveBeenCalledTimes(1);
  });

  it("starts nothing for a missing or wrong secret, an unset secret, or when outreach is switched off", async () => {
    expect((await GET(req())).status).toBe(401);
    expect((await GET(req("Bearer nope"))).status).toBe(401);
    env({ OUTREACH_CRON_SECRET: undefined });
    expect((await GET(req(`Bearer ${SECRET}`))).status).toBe(503);
    env({ OUTREACH_CRON_SECRET: SECRET, OUTREACH_ENABLED: "false" });
    expect((await GET(req(`Bearer ${SECRET}`))).status).toBe(503);
    expect(afterMock).not.toHaveBeenCalled();
    expect(cycle).not.toHaveBeenCalled();
  });

  it("is only active on Vercel: anywhere else it answers 404 and starts nothing, even with the right secret (no accidental second runner)", async () => {
    env({ VERCEL: undefined });
    const res = await GET(req(`Bearer ${SECRET}`));
    expect(res.status).toBe(404);
    expect(afterMock).not.toHaveBeenCalled();
    expect(cycle).not.toHaveBeenCalled();
  });

  it("never echoes the secret in a response", async () => {
    expect(JSON.stringify(await (await GET(req("Bearer nope"))).json())).not.toContain(SECRET);
  });

  it("its route duration is a literal that fits Vercel Hobby (<= 300 s) and outlasts the cycle's own hard stop", () => {
    expect(maxDuration).toBeGreaterThan(HARD_STOP_MS / 1000);
    expect(maxDuration).toBeLessThanOrEqual(300);
    const src = readFileSync("src/app/api/cron/outreach-inline/route.ts", "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
    expect(src).toMatch(/export const maxDuration = \d+;/); // a literal: an imported constant fails the production build
  });

  it("runs the existing cycle only: it does not use the Netlify hand-off, the long-running runner, or any send path", () => {
    const src = readFileSync("src/app/api/cron/outreach-inline/route.ts", "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
    expect(src).not.toMatch(/dispatch|netlify|runner|sendDraftFor|send-workflow/i);
    expect(src).toContain("runOutreachInBackground");
  });
});
