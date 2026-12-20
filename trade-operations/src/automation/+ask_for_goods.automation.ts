import { automation, msg } from '@norbital-ai/fuselage';

/**
 * Ask, from the reservation dialog: tells the salesperson who reserved goods which order wants some of them, and opens
 * the product, where Give is. It names the order by its number, since whoever asks may not read it.
 */
export default automation({
	description: 'automations.ask_for_goods.description',
	mode: 'call',
	input: {
		/** The order the goods are reserved for, and the asker's own. */
		order_number: { kind: 'text' },
		for_order: { kind: 'text' },
		product: { kind: 'ref', to: 'products' },
		/** With its unit, as the asker saw it. */
		quantity: { kind: 'text' }
	},
	output: { kind: 'object', fields: { notified: { kind: 'bool' } } },
	policies: ['kingdee_sync'],
	run: function* (input, ctx) {
		const asker =
			ctx.trigger.kind === 'person' && ctx.trigger.actor.kind === 'member'
				? ctx.trigger.actor.id
				: null;
		if (asker === null) return { notified: false };
		const { orders, products, sys_user } = yield* ctx.query({
			orders: {
				where: { number: { eq: input.order_number }, active: { eq: true } },
				fields: ['number', 'owner'],
				limit: 1
			},
			products: { where: { id: { eq: input.product } }, fields: ['name'], limit: 1 },
			sys_user: { where: { id: { eq: asker } }, fields: ['name', 'email'], limit: 1 }
		});
		const [order] = orders.rows;
		const [product] = products.rows;
		const [sender] = sys_user.rows;
		if (!order || !product || !sender) return yield* ctx.refuse('errors.order_not_found');
		const said = {
			sender: sender.name?.trim() || (sender.email ?? ''),
			quantity: input.quantity,
			product: product.name,
			number: order.number,
			for_order: input.for_order
		};
		yield* ctx.notify([
			{
				to: [{ user: order.owner }],
				title: msg('notifications.stock.ask_title', said),
				description: msg('notifications.stock.ask_body', said),
				link: { path: `/app/operations/warehouse/stock?tab=stock&product=${product.id}` },
				// the same request said twice within the hour is told once
				once: `ask:${asker}:${order.id}:${product.id}:${input.for_order}:${input.quantity}:${ctx.now.slice(0, 13)}`
			}
		]);
		return { notified: true };
	}
});
