"use client";

import { useCallback, useEffect, useState } from "react";
import { Import } from "lucide-react";
import { apiRequest } from "@/lib/client/api";

interface SwitchState {
  on: boolean;
  updatedAt: string | null;
  updatedBy: string | null;
}

type View = { kind: "loading" } | { kind: "ready"; state: SwitchState; saving: boolean; error?: string } | { kind: "error"; message: string };

const SWITCH_URL = "/api/outreach-import";

/**
 * The sidebar's Outreach Import ON/OFF switch (below Gmail Drafts). It only ever shows the state the server confirmed (read back after a change);
 * the runner enforces the same stored setting on its own (see lib/outreach/import-switch.ts), so this control is not the safeguard, only the remote.
 */
export function OutreachImportToggle() {
  const [view, setView] = useState<View>({ kind: "loading" });

  const load = useCallback(async () => {
    const res = await apiRequest<SwitchState>(SWITCH_URL, { cache: "no-store" });
    setView(res.ok ? { kind: "ready", state: res.data, saving: false } : { kind: "error", message: res.message });
  }, []);

  useEffect(() => {
    let alive = true;
    void apiRequest<SwitchState>(SWITCH_URL, { cache: "no-store" }).then((res) => {
      if (alive) setView(res.ok ? { kind: "ready", state: res.data, saving: false } : { kind: "error", message: res.message });
    });
    return () => {
      alive = false;
    };
  }, []);

  const toggle = async () => {
    if (view.kind !== "ready" || view.saving) return;
    const want = !view.state.on;
    setView({ ...view, saving: true, error: undefined });
    const res = await apiRequest<SwitchState>(SWITCH_URL, { method: "PUT", body: JSON.stringify({ on: want }) });
    if (res.ok) setView({ kind: "ready", state: res.data, saving: false });
    else setView({ kind: "ready", state: view.state, saving: false, error: res.message });
  };

  if (view.kind === "error") {
    return (
      <button type="button" onClick={() => void load()} className="flex items-center gap-4 rounded-lg px-4 py-3 text-left text-base font-medium text-ink/90 transition-colors hover:bg-navy-700">
        <Import size={22} aria-hidden />
        <span className="flex-1">Outreach Import</span>
        <span className="text-xs text-ink/70">Retry</span>
      </button>
    );
  }

  const on = view.kind === "ready" ? view.state.on : false;
  const busy = view.kind === "loading" || (view.kind === "ready" && view.saving);
  const pill = view.kind === "loading" ? "…" : view.saving ? "Saving…" : on ? "ON" : "OFF";
  const error = view.kind === "ready" ? view.error : undefined;

  return (
    <div className="flex flex-col">
      <button
        type="button"
        role="switch"
        aria-checked={on}
        aria-busy={busy}
        disabled={busy}
        onClick={() => void toggle()}
        title={on ? "Outreach Import is ON: Connections are imported from the Outreach Databases. Click to switch OFF." : "Outreach Import is OFF: only manual Connections are drafted. Click to switch ON."}
        className="flex items-center gap-4 rounded-lg px-4 py-3 text-left text-base font-medium text-ink/90 transition-colors hover:bg-navy-700 disabled:cursor-wait"
      >
        <Import size={22} aria-hidden />
        <span className="flex-1">Outreach Import</span>
        <span
          data-testid="outreach-import-state"
          className={`rounded-full px-2.5 py-0.5 text-xs font-bold ${view.kind === "ready" && !view.saving ? (on ? "bg-accent-strong text-on-accent" : "border border-line text-ink/80") : "text-ink/70"}`}
        >
          {pill}
        </span>
      </button>
      {error && (
        <p role="alert" className="px-4 pb-1 text-xs text-ink/80">
          Not saved: {error}
        </p>
      )}
    </div>
  );
}
