const linked = { status: { eq: 'confirmed' }, archived: { eq: false } } as const;
const failed = { $sync: { kingdee: { status: { eq: 'failed' } } } } as const;
/** Linked orders whose latest change failed to reach Kingdee. */
export const failedOrders = { ...linked, ...failed } as const;
/** Linked orders to follow up in Kingdee: the failed ones, and those it has yet to audit (or read back). */
export const followUpOrders = {
	...linked,
	or: [
		{ kingdee: { is_null: true } },
		{ kingdee: { contains: { status: 'draft', closed: false } } },
		failed
	]
} as const;
