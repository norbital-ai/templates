import { automation, msg } from '@norbital-ai/fuselage';

/**
 * Lightweight peer coordination ping invoked from the Warehouse Daily Forecast Drawer.
 * Accepts `order_number` + `product` (never `t.ref('order_lines')`) so Sales reps can ping
 * peers holding stock in the same pool without holding read access to the peer's full order.
 */
export default automation({
	description: 'automations.ping_stock_holder.description',
	mode: 'call',
	input: {
		order_number: { kind: 'text' },
		product: { kind: 'ref', to: 'products' },
		region_label: { kind: 'text', optional: true },
		note: { kind: 'text', optional: true }
	},
	output: {
		kind: 'object',
		fields: {
			notified: { kind: 'bool' }
		}
	},
	policies: ['kingdee_sync'],
	run: function* (input, ctx) {
		const requesterId =
			ctx.trigger.kind === 'person' && ctx.trigger.actor.kind === 'member'
				? ctx.trigger.actor.id
				: null;
		const { orders, products, sys_user } = yield* ctx.query({
			orders: {
				where: { number: { eq: input.order_number.trim() }, active: { eq: true } },
				fields: ['number', 'owner', 'direction'],
				limit: 1
			},
			products: {
				where: { id: { eq: input.product } },
				fields: ['name', 'source_number', 'external_code'],
				limit: 1
			},
			sys_user: {
				where: requesterId ? { id: { eq: requesterId } } : { active: { eq: false } },
				fields: ['name'],
				limit: 1
			}
		});
		const order = orders.rows[0];
		const product = products.rows[0];
		if (!order || !product) return yield* ctx.refuse('errors.order_not_found');
		const sender = sys_user.rows[0]?.name?.trim() || '';
		const productLabel = product.name || product.source_number || product.external_code;
		const regionSuffix = input.region_label?.trim() ? ` (${input.region_label.trim()})` : '';
		const noteText = input.note?.trim();
		const hourBucket = ctx.now.slice(0, 13);

		yield* ctx.notify([
			{
				to: [{ user: order.owner }],
				title: sender
					? msg('notifications.stock.ping_title', {
							sender,
							number: order.number
						})
					: msg('notifications.stock.ping_title_team', {
							number: order.number
						}),
				description: sender
					? noteText
						? msg('notifications.stock.ping_body_note', {
								sender,
								product: `${productLabel}${regionSuffix}`,
								number: order.number,
								note: noteText
							})
						: msg('notifications.stock.ping_body', {
								sender,
								product: `${productLabel}${regionSuffix}`,
								number: order.number
							})
					: noteText
						? msg('notifications.stock.ping_body_note_team', {
								product: `${productLabel}${regionSuffix}`,
								number: order.number,
								note: noteText
							})
						: msg('notifications.stock.ping_body_team', {
								product: `${productLabel}${regionSuffix}`,
								number: order.number
							}),
				link: { model: 'orders' as const, id: order.id },
				once: `stock:ping:${order.id}:${product.id}:${requesterId ?? 'sys'}:${hourBucket}`
			}
		]);
		return { notified: true };
	}
});
