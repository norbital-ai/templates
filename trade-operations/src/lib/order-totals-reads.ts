// Thin `PageContext` query adapter for sales/purchase order totals in a period and scope.
import type { PageContext } from '@norbital-ai/fuselage/page';
import {
	tradedOrdersWhere,
	type OrderScope,
	type OrderTotalsRange
} from '../service/order_trade/+service.js';

export type SalesTotalsCtx = Pick<
	PageContext<'manager' | 'finance' | 'sales' | 'sales_all_orders' | 'procurement_all_orders'>,
	'query'
>;
export type PurchasingTotalsCtx = Pick<
	PageContext<
		'manager' | 'finance' | 'sales_all_orders' | 'procurement' | 'procurement_all_orders'
	>,
	'query'
>;

export type OrderTotalsTarget =
	| { readonly direction: 'sales'; readonly ctx: SalesTotalsCtx }
	| { readonly direction: 'purchasing'; readonly ctx: PurchasingTotalsCtx };

/** What a range's sales or purchase orders add up to: how many the list shows, and what their lines hold. */
export const orderTotalsReads = (
	target: OrderTotalsTarget,
	range: OrderTotalsRange,
	scope: OrderScope
) => {
	const where = tradedOrdersWhere(target.direction, range, scope);
	if (target.direction === 'sales') {
		const salesWhere = { ...where, direction: { eq: 'sales' as const } };
		return {
			orders: target.ctx.query.orders({
				name: 'row',
				where: salesWhere,
				aggregate: { count: true }
			}),
			lines: target.ctx.query.order_lines({
				name: 'default',
				where: { order: { is: salesWhere } },
				aggregate: { by: ['unit', 'currency'], sum: ['quantity', 'total'] },
				limit: 10_000
			})
		};
	}
	const purchasingWhere = { ...where, direction: { eq: 'purchasing' as const } };
	return {
		orders: target.ctx.query.orders({
			name: 'row',
			where: purchasingWhere,
			aggregate: { count: true }
		}),
		lines: target.ctx.query.order_lines({
			name: 'default',
			where: { order: { is: purchasingWhere } },
			aggregate: { by: ['unit', 'currency'], sum: ['quantity', 'total'] },
			limit: 10_000
		})
	};
};
