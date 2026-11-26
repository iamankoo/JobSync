import { createGoogleClient } from "@/lib/google-sheets/client";
import { loadSheetsConfig } from "@/lib/google-sheets/config";
import { loadOutreachConfig, type OutreachConfig } from "./config";
import { OutreachSheet } from "./sheet";

/**
 * The OutreachSheet on the Outreach Database spreadsheet, with the app's existing service-account credentials. Never the production sheet.
 * (Moved here unchanged from run.ts so the Outreach Import switch can open it without importing the whole cycle; run.ts re-exports it.)
 */
export function openOutreachSheet(config: OutreachConfig = loadOutreachConfig()): OutreachSheet {
  const base = loadSheetsConfig();
  if (!config.spreadsheetId) throw new Error("OUTREACH_SPREADSHEET_ID is not set.");
  if (config.spreadsheetId === base.spreadsheetId) throw new Error("OUTREACH_SPREADSHEET_ID must not be the production spreadsheet.");
  return new OutreachSheet(createGoogleClient({ ...base, spreadsheetId: config.spreadsheetId }), config.masterTab, config.spreadsheetId);
}
