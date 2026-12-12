const linked = { status: { eq: 'confirmed' }, archived: { eq: false } } as const;
const failed = { $sync: { kingdee: { status: { eq: 'failed' } } } } as const;
/** Linked orders whose latest change failed to reach Kingdee. */
export const failedOrders = { ...linked, ...failed } as const;
/** Show open orders waiting for a unique employee binding even after Kingdee audited them. */
export const followUpOrders = {
	...linked,
	or: [
		{ kingdee: { is_null: true } },
		{ kingdee: { contains: { status: 'draft', closed: false } } },
		{ kingdee: { contains: { status: 'issued', closed: false, owner_verified: false } } },
		failed
	]
} as const;
