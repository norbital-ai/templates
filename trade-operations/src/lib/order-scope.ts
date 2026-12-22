// Which orders a list shows. Every order is in one of the first three, by where it stands.
export const orderScopes = ['active', 'fulfilled', 'archived', 'all'] as const;
export type OrderScope = (typeof orderScopes)[number];

export const ordersIn = {
	/** Something of it is still to move, and Kingdee has not closed it. */
	active: {
		active: { eq: true },
		or: [
			{ line_count: { eq: 0 } },
			{ open_line_count: { gt: 0 } },
			{ unreported_line_count: { gt: 0 } }
		]
	},
	/** All of it moved, or Kingdee closed it. */
	fulfilled: {
		voided: { eq: false },
		or: [
			{ active: { eq: false } },
			{
				line_count: { gt: 0 },
				open_line_count: { eq: 0 },
				unreported_line_count: { eq: 0 }
			}
		]
	},
	/** Archived here or voided in Kingdee. */
	archived: { voided: { eq: true } },
	all: {}
} as const satisfies Readonly<Record<OrderScope, object>>;
