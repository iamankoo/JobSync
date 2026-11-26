import "server-only";
import type { MemberId } from "@/config/members";
import { ApiError } from "@/lib/api/responses";
import { loadOutreachConfig } from "./config";
import { readImportSwitch, writeImportSwitch, type ImportSwitchState } from "./import-switch";
import { openOutreachSheet } from "./open-sheet";
import type { OutreachSheet } from "./sheet";

/**
 * The real wiring of the Outreach Import switch (see import-switch.ts): the Outreach State tab of the Outreach Database spreadsheet, through the
 * app's existing service account. One Sheets client per server instance; every read is fresh.
 */
let sheet: OutreachSheet | null = null;
const stateSheet = (): OutreachSheet => (sheet ??= openOutreachSheet());

/** Tests only. */
export function setImportSwitchSheetForTesting(s: OutreachSheet | null): void {
  sheet = s;
}

const configured = () => sheet !== null || Boolean(loadOutreachConfig().spreadsheetId);

const notConfigured = () => new ApiError(503, "outreach_not_configured", "The Outreach Database is not configured on this server.");

export async function getOutreachImportSwitch(): Promise<ImportSwitchState> {
  if (!configured()) throw notConfigured();
  return readImportSwitch(stateSheet());
}

export async function setOutreachImportSwitch(on: boolean, by: MemberId, now: Date = new Date()): Promise<ImportSwitchState> {
  if (!configured()) throw notConfigured();
  return writeImportSwitch(stateSheet(), on, by, now);
}

/**
 * For the drafting worker (network-finder/pipeline.ts runPendingDrafts, used by the outreach runner AND the Network Finder cron): may Connections
 * imported from the Outreach Database be drafted right now? No Outreach Database configured = true (nothing was ever imported, nothing changes).
 * The setting cannot be read = false (fail closed: manual Connections are still drafted; imported ones simply wait for a later run).
 */
export async function importedConnectionsDraftable(): Promise<boolean> {
  if (!configured()) return true;
  try {
    return (await readImportSwitch(stateSheet())).on;
  } catch {
    return false;
  }
}
