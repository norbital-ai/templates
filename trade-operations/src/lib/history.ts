/** The first day the account-wide reports cover: invoices, purchases and settlements. Every order is kept, older ones too. */
export const historyFrom = '2025-01-01';
/** The earliest day a balance can be told as at: the one before. */
export const earliestCutoff = '2024-12-31';
/** `historyFrom` as Kingdee's SQL takes it. */
export const historyFromSql = historyFrom.replaceAll('-', '');
