/**
 * OUTREACH IMPORT ON/OFF switch (the sidebar "Outreach Import" control).
 *
 * ON  (the default, and the behaviour before this switch existed): the runner imports Connections from the Outreach Database as before, and
 *     drafting considers manual AND imported Connections.
 * OFF: no new Connection is created from the Outreach Database (not even a claim that was already queued), and drafting skips Connections that
 *     were imported from it. Nothing already imported is changed, hidden or deleted; manual Connections, the runner, Gmail and everything else
 *     carry on exactly as before.
 *
 * The state lives in the existing "Outreach State" tab of the Outreach Database spreadsheet, as APPEND-ONLY rows
 * `setting:outreach-import | on|<member> or off|<member> | <ISO time>`: the LAST row with this key is the current value. Rows are never updated
 * in place, so the lock housekeeping that deletes rows in that tab (sheet.ts acquireLock) can never shift or overwrite the setting.
 * No row at all = ON. Any value that is not recognised = OFF (fail closed).
 */
import { MEMBER_IDS, type MemberId } from "@/config/members";
import type { Connection } from "@/types/domain";
import type { OutreachSheet } from "./sheet";

export const IMPORT_SWITCH_KEY = "setting:outreach-import";

/** Every Connection the importer creates starts its notes with this line (importer.ts connectionInputFor): how an imported Connection is recognised. */
export const OUTREACH_IMPORT_NOTE_PREFIX = "Source: Outreach Database";

export interface ImportSwitchState {
  on: boolean;
  /** When the switch was last changed (null = never changed: the default ON). */
  updatedAt: string | null;
  /** Who changed it last (null = never changed, or not recorded). */
  updatedBy: MemberId | null;
}

/** A Connection created by the Outreach Database import (not one a member added by hand or pasted into the sheet). */
export const isOutreachImportedConnection = (c: Pick<Connection, "notes">): boolean => (c.notes ?? "").startsWith(OUTREACH_IMPORT_NOTE_PREFIX);

export function parseImportSwitch(row: { value: string; at: string } | undefined): ImportSwitchState {
  if (!row) return { on: true, updatedAt: null, updatedBy: null };
  const [state, by] = row.value.trim().toLowerCase().split("|");
  const member = (MEMBER_IDS as readonly string[]).includes(by ?? "") ? (by as MemberId) : null;
  const at = Number.isNaN(Date.parse(row.at)) ? null : new Date(Date.parse(row.at)).toISOString();
  return { on: state === "on", updatedAt: at, updatedBy: member };
}

export const formatImportSwitch = (on: boolean, by: MemberId): string => `${on ? "on" : "off"}|${by}`;

export async function readImportSwitch(sheet: Pick<OutreachSheet, "readSetting">): Promise<ImportSwitchState> {
  return parseImportSwitch(await sheet.readSetting(IMPORT_SWITCH_KEY));
}

/**
 * Saves the switch and returns what is stored AFTERWARDS (read back), so the caller only ever shows a confirmed state. When two members switch
 * at the same moment, the later append wins and both see that value.
 */
export async function writeImportSwitch(sheet: Pick<OutreachSheet, "readSetting" | "appendSetting">, on: boolean, by: MemberId, now: Date): Promise<ImportSwitchState> {
  await sheet.appendSetting(IMPORT_SWITCH_KEY, formatImportSwitch(on, by), now.toISOString());
  return readImportSwitch(sheet);
}
