import type { PageContext } from '@norbital-ai/fuselage/page';

/**
 * The purchase orders sales lines name. A line holds the number as Kingdee does, in words: most are the number of a
 * purchase order here, the rest a supplier's own.
 */
export const purchaseOrdersNamed = (
	ctx: PageContext,
	numbers: readonly (string | null | undefined)[]
) => {
	const poCtx = ctx.for(
		'manager',
		'finance',
		'sales_all_orders',
		'procurement',
		'procurement_all_orders'
	);
	const named = [...new Set(numbers.flatMap((number) => (number?.trim() ? [number.trim()] : [])))];
	return named.length > 0 && poCtx !== null
		? poCtx.query.orders({
				name: 'row',
				where: {
					direction: { eq: 'purchasing' },
					or: named.map((reference) => ({ kingdee: { contains: { reference } } }))
				},
				limit: 500
			})
		: null;
};
/** The one purchase order of that number; none where no order or several have it. */
export const purchaseOrderOf = (
	read: ReturnType<typeof purchaseOrdersNamed>,
	number: string | null | undefined
) => {
	const found = (read?.current?.rows ?? []).filter(
		(order) => order.kingdee?.reference === number?.trim()
	);
	return found.length === 1 ? found[0]?.id : undefined;
};
