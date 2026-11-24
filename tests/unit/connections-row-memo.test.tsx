// @vitest-environment jsdom
/**
 * The Connections table re-renders only the rows that changed: a background refresh (new objects, same values), a newly added Connection and a status
 * change no longer re-render all ~2,300 rows. The DOM is unchanged. (CompanyMark is rendered once per row, so its render count counts row renders.)
 */
import { describe, expect, it, vi } from "vitest";
import { act, render, screen, within } from "@testing-library/react";

const rowRenders = vi.fn();
vi.mock("@/components/ui/company-mark", () => ({
  CompanyMark: ({ name }: { name: string }) => {
    rowRenders(name);
    return <span data-testid="mark">{name[0]}</span>;
  },
}));

import { ConnectionsBrowser } from "@/components/connections/connections-browser";
import type { Connection } from "@/types/domain";

const N = 120;
const make = (i: number, over: Partial<Connection> = {}): Connection => ({
  connectionId: `conn_${i}`, memberId: (["anni", "lukky", "rishii"] as const)[i % 3], name: `Person ${i}`, company: `Company ${i}`, role: "Manager", email: `p${i}@c${i}.example.com`,
  status: "Not Connected", createdAt: "2026-11-20T10:00:00.000Z", updatedAt: "2026-11-20T10:00:00.000Z", ...over,
});
const list = (over: Record<number, Partial<Connection>> = {}) => Array.from({ length: N }, (_, i) => make(i, over[i]));
const ui = (c: Connection[]) => <ConnectionsBrowser connections={c} me="anni" timeZone="Asia/Kolkata" />;

describe("Connections rows are memoised on their values", () => {
  it("first render draws every row once", () => {
    rowRenders.mockClear();
    render(ui(list()));
    expect(rowRenders).toHaveBeenCalledTimes(N);
  });

  it("a background refresh with NEW objects but the same values re-renders no row", async () => {
    const v = render(ui(list()));
    rowRenders.mockClear();
    await act(async () => v.rerender(ui(list())));
    expect(rowRenders).toHaveBeenCalledTimes(0);
    expect(screen.getAllByTestId("connection-row")).toHaveLength(N);
  });

  it("one Connection added at the top re-renders only that row, and the # column still counts every row correctly", async () => {
    const v = render(ui(list()));
    rowRenders.mockClear();
    await act(async () => v.rerender(ui([make(9000, { name: "Newly Added" }), ...list()])));
    expect(rowRenders).toHaveBeenCalledTimes(1);
    const rows = screen.getAllByTestId("connection-row");
    expect(rows).toHaveLength(N + 1);
    expect(within(rows[0]).getByText("Newly Added")).toBeTruthy();
    expect(rows.map((r) => r.querySelector("td")!.textContent)).toEqual(rows.map((_, i) => String(i + 1)));
  });

  it("a change to ONE Connection (any field) re-renders exactly that row, with the new values", async () => {
    const v = render(ui(list()));
    rowRenders.mockClear();
    await act(async () => v.rerender(ui(list({ 7: { name: "Person Seven Renamed", email: "new7@c.example.com" } }))));
    expect(rowRenders).toHaveBeenCalledTimes(1);
    const row = screen.getAllByTestId("connection-row")[7];
    expect(within(row).getByText("Person Seven Renamed")).toBeTruthy();
    expect(within(row).getByTestId("connection-row-email").textContent).toBe("new7@c.example.com");
  });

  it("a field the row does not show (the status) still updates the row, so Edit and Details never use a stale record", async () => {
    const v = render(ui(list()));
    rowRenders.mockClear();
    await act(async () => v.rerender(ui(list({ 3: { status: "Messaged" } }))));
    expect(rowRenders).toHaveBeenCalledTimes(1); // the memo compares every property, not just the displayed ones
  });
});
