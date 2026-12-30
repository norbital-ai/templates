import { automation, new_id } from '@norbital-ai/fuselage';
import { cmpDecimal, subDecimal } from '@norbital-ai/fuselage/pure';
import { Effect } from 'effect';
import { decimal, sum, text, usdOn } from '../service/calculations/+service.ts';

export default automation({
	mode: 'call',
	description: 'automations.drawdown_earmark_po.description',
	input: {
		po: { kind: 'ref', to: 'purchase_order' },
		amount: { kind: 'decimal', scale: 2, optional: true }
	},
	policies: ['po_earmarks'],
	starters: ['treasury', 'finance'],
	run: function* ({ po, amount }, ctx) {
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
		if (order === undefined || order.is_cancelled || order.no_financing)
			return yield* ctx.refuse('errors.po_covered');
		const orderAmount = decimal(order.amount);
		if (order.supplier === null || orderAmount.value <= 0n)
			return yield* ctx.refuse('errors.po_incomplete');
		const covered = sum(
			po_financing.rows.flatMap((f) =>
				f.drawdown !== null && f.drawdown.status !== 'cancelled' ? [decimal(f.drawdown.amount)] : []
			)
		);
		const remaining = subDecimal(orderAmount, covered);
		if (remaining.value <= 0n) return yield* ctx.refuse('errors.po_covered');
		const requested = amount == null ? remaining : decimal(amount);
		if (requested.value <= 0n || cmpDecimal(requested, remaining) > 0)
			return yield* ctx.refuse('errors.po_covered');
		const on = order.po_date ?? ctx.today;
		const rates =
			order.currency === 'USD'
				? []
				: (yield* ctx.query.fx_rate({
						name: 'rates',
						where: { currency: { eq: order.currency }, rate_date: { lte: on } },
						order_by: { rate_date: 'desc' },
						limit: 1
					})).rows;
		const fx = usdOn(order.currency, on, rates);
		if (fx === null) return yield* ctx.refuse('errors.po_no_fx');
		const line = new_id('drawdown');
		yield* ctx.transaction([
			ctx.create.drawdown([
				{
					id: line,
					status: 'earmarked',
					product: order.lc_requested ? 'lc' : 'if',
					supplier: order.supplier,
					currency: order.currency,
					amount: text(requested),
					fx_rate_to_usd: fx,
					expected_draw_date: order.payment_date ?? facility_form.rows[0]?.pay_by_date ?? null,
					purpose: order.po_number === null ? null : `PO ${order.po_number}`
				}
			]),
			ctx.create.po_financing([{ purchase_order: order.id, drawdown: line }])
		]);
	}
});
