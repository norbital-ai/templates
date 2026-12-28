/** Authoring defaults shared by the workspace, new orders and empty price books. */
export const workspaceCurrency = 'SGD';
export const documentLanguages = ['en', 'zh'] as const;
/** How many months after its date an order's offer stands, until an administrator sets otherwise. */
export const DEFAULT_VALIDITY_MONTHS = 3;
/** What the daily checks look for until an administrator sets otherwise, in days. */
export const DEFAULT_CHECKS = {
	remind_days: 14,
	delivery_order_days: 3,
	unfulfilled_so_days: 3,
	unfulfilled_po_days: 3,
	reservation_release_days: 1,
	prepayment_days: 3,
	old_stock_days: [90, 180],
	overdue_days: [0, 30, 60, 90]
} as const;
