// Thin `Reader` query adapter for sales/purchase order totals in a period and scope.
import type { Row } from '@norbital-ai/fuselage';
import type { Reader } from '../reads/io.js';
import { tradedOrdersWhere, type OrderScope, type OrderTotalsRange } from './+service.js';

/** What a range's sales or purchase orders add up to: how many the list shows, and what their lines hold. */
export const orderTotalsReads = <E>(
	ctx: Reader<E>,
	direction: Row<'orders'>['direction'],
	range: OrderTotalsRange,
	scope: OrderScope
) => ({
	orders: ctx.query.orders({
		name: 'row',
		where: tradedOrdersWhere(direction, range, scope),
		aggregate: { count: true }
	}),
	lines: ctx.query.order_lines({
		name: 'default',
		where: { order: { is: tradedOrdersWhere(direction, range, scope) } },
		aggregate: { by: ['unit', 'currency'], sum: ['quantity', 'total'] },
		limit: 10_000
	})
});
