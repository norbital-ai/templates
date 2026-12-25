import { Effect } from 'effect';
import { automation, new_id } from '@norbital-ai/fuselage';
import { usdPerUnit } from '../lib/treasury.js';

/**
 * Earmark it: an earmark for a purchase order no open line covers yet, filled from the order (supplier, amount and
 * currency, the payment date or its financing request's pay-by date) and linked to it. Treasury picks the bank when
 * it allocates the earmark; an order that needs no financing, or is cancelled, is refused.
 */
export default automation({
	mode: 'call',
	description: 'automations.drawdown_earmark_po.description',
	input: { po: { kind: 'ref', to: 'purchase_order' } },
	policies: ['po_earmarks'],
	run: function* ({ po }, ctx) {
		const { purchase_order, po_financing, facility_form } = yield* Effect.all(
			{
				purchase_order: ctx.query.purchase_order({
					name: 'row',
					where: { id: { eq: po } },
					limit: 1
				}),
				po_financing: ctx.query.po_financing({
					name: 'default',
					where: { purchase_order: { eq: po } },
					omit: ['purchase_order']
				}),
				facility_form: ctx.query.facility_form({
					name: 'row',
					where: { purchase_order: { eq: po } },
					order_by: { created_at: 'desc' },
					limit: 1
				})
			},
			{ concurrency: 'unbounded' }
		);
		const order = purchase_order.rows[0];
		if (order === undefined) return yield* ctx.refuse('errors.po_covered');
		if (
			order.is_cancelled ||
			order.no_financing ||
			po_financing.rows.some((f) => f.drawdown?.status !== 'cancelled')
		)
			return yield* ctx.refuse('errors.po_covered');
		if (order.supplier === null || Number(order.amount) <= 0)
			return yield* ctx.refuse('errors.po_incomplete');
		// the order's currency on its date: the latest rate on or before it
		const on = order.po_date ?? ctx.today;
		const rates =
			order.currency === 'USD'
				? []
				: (yield* ctx.query.fx_rate({
						name: 'default',
						where: { currency: { eq: order.currency }, rate_date: { lte: on } },
						order_by: { rate_date: 'desc' },
						limit: 1
					})).rows;
		const fx = usdPerUnit(order.currency, on, rates);
		if (fx === null) return yield* ctx.refuse('errors.po_no_fx');
		const line = new_id('drawdown');
		yield* ctx.transaction([
			ctx.create.drawdown([
				{
					id: line,
					status: 'earmarked',
					supplier: order.supplier,
					currency: order.currency,
					amount: order.amount,
					fx_rate_to_usd: fx,
					expected_draw_date: order.payment_date ?? facility_form.rows[0]?.pay_by_date ?? null,
					purpose: order.po_number === null ? null : `PO ${order.po_number}`
				}
			]),
			ctx.create.po_financing([{ purchase_order: order.id, drawdown: line }])
		]);
	}
});
