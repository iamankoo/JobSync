/**
 * A counter that goes up whenever THIS process writes the Outreach Send Ledger, so a cached copy of the ledger (the Drafts page's Sent count) is dropped
 * at once after any write. Kept in its own tiny module so the writer (sheet.ts) and the reader (gmail/sent-counter.ts) do not depend on each other.
 */
let version = 0;
export const sendLedgerVersion = (): number => version;
export const bumpSendLedgerVersion = (): void => {
  version += 1;
};
