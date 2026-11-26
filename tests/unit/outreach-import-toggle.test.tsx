// @vitest-environment jsdom
/**
 * The sidebar's Outreach Import switch: directly below Gmail Drafts, clear ON / OFF labels, shows only the state the server confirmed. The sidebar is
 * otherwise unchanged (same links, same order).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

vi.mock("next/navigation", () => ({ usePathname: () => "/gmail", useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }) }));
vi.mock("@/components/layout/chat-unread-badge", () => ({ ChatUnreadBadge: () => null }));

import { Sidebar } from "@/components/layout/sidebar";
import { MEMBERS } from "@/config/members";
import { NAV_ITEMS } from "@/config/nav";

let stored = { on: true, updatedAt: null as string | null, updatedBy: null as string | null };
let failPut = false;
const calls: { method: string; body?: string }[] = [];

beforeEach(() => {
  stored = { on: true, updatedAt: null, updatedBy: null };
  failPut = false;
  calls.length = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      calls.push({ method, ...(typeof init?.body === "string" ? { body: init.body } : {}) });
      if (!String(url).endsWith("/api/outreach-import")) return new Response("{}", { status: 404 });
      if (method === "PUT") {
        if (failPut) return Response.json({ error: { code: "data_service_unavailable", message: "Sheets is busy." } }, { status: 503 });
        stored = { on: JSON.parse(String(init?.body)).on, updatedAt: new Date().toISOString(), updatedBy: "anni" };
      }
      return Response.json({ data: stored });
    }),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const renderSidebar = () => render(<Sidebar current={MEMBERS[0]!} />);

describe("Outreach Import switch in the sidebar", () => {
  it("sits directly below Gmail Drafts; every existing link is still there in the same order", async () => {
    renderSidebar();
    const nav = screen.getByRole("navigation", { name: "Main" });
    const items = Array.from(nav.children).map((el) => el.textContent?.replace(/(ON|OFF|…|Saving…)$/, "").trim());
    expect(items).toEqual([...NAV_ITEMS.map((i) => i.label), "Outreach Import"]);
    expect(within(nav).getAllByRole("link").map((a) => a.getAttribute("href"))).toEqual(NAV_ITEMS.map((i) => i.href));
  });

  it("shows ON when the stored setting is ON, and switches OFF and back ON from the sidebar", async () => {
    renderSidebar();
    const sw = await screen.findByRole("switch", { name: /Outreach Import/ });
    await waitFor(() => expect(sw.getAttribute("aria-checked")).toBe("true"));
    expect(screen.getByTestId("outreach-import-state").textContent).toBe("ON");
    fireEvent.click(sw);
    await waitFor(() => expect(screen.getByTestId("outreach-import-state").textContent).toBe("OFF"));
    expect(sw.getAttribute("aria-checked")).toBe("false");
    expect(calls.find((c) => c.method === "PUT")?.body).toBe(JSON.stringify({ on: false }));
    fireEvent.click(sw);
    await waitFor(() => expect(screen.getByTestId("outreach-import-state").textContent).toBe("ON"));
  });

  it("shows OFF after a reload when the stored setting is OFF (it persists on the server)", async () => {
    stored = { on: false, updatedAt: "2026-11-26T10:00:00.000Z", updatedBy: "lukky" };
    renderSidebar();
    await waitFor(() => expect(screen.getByTestId("outreach-import-state").textContent).toBe("OFF"));
  });

  it("a failed save keeps the confirmed state and says it was not saved", async () => {
    renderSidebar();
    const sw = await screen.findByRole("switch", { name: /Outreach Import/ });
    await waitFor(() => expect(screen.getByTestId("outreach-import-state").textContent).toBe("ON"));
    failPut = true;
    fireEvent.click(sw);
    await waitFor(() => expect(screen.getByRole("alert").textContent).toMatch(/Not saved/));
    expect(screen.getByTestId("outreach-import-state").textContent).toBe("ON");
  });
});
