/** Routing only: "/" is redirected (server-side, 307) to "/login". Nothing else about the site's routes changes. */
import { describe, expect, it } from "vitest";
import nextConfig from "../../next.config";

describe("root redirect", () => {
  it("redirects exactly '/' to '/login' with a temporary (307) redirect, and nothing else", async () => {
    const redirects = await nextConfig.redirects!();
    expect(redirects).toEqual([{ source: "/", destination: "/login", permanent: false }]);
  });

  it("cannot loop: the destination is not matched by any redirect source, and it is not the source", async () => {
    const redirects = await nextConfig.redirects!();
    for (const r of redirects) {
      expect(r.destination).not.toBe(r.source);
      expect(redirects.some((o) => o.source === r.destination)).toBe(false);
    }
  });

  it("leaves /login, /privacy and /terms alone", async () => {
    const sources = (await nextConfig.redirects!()).map((r) => r.source);
    for (const p of ["/login", "/privacy", "/terms", "/dashboard"]) expect(sources).not.toContain(p);
  });
});
