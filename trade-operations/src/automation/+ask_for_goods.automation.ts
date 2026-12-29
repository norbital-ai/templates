import { Effect } from 'effect';
import { automation, msg } from '@norbital-ai/fuselage';
import { regionKeyOf, regionLabelOf } from '../service/quantities/+service.js';

/**
 * Ask, from the reservation dialog: tells whoever has goods of a product reserved in a region, for a delivery dated today
 * or later, which order wants some of them, and opens the product, where Release and Give are. Whoever asks names only
 * their own order: they may not read who holds the goods.
 */
export default automation({
	description: 'automations.ask_for_goods.description',
	mode: 'call',
	input: {
		/** The region the goods are reserved in (`regionKeyOf`), and the asker's own order. */
		region: { kind: 'text' },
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
		const { order_lines, warehouses, products, sys_user } = yield* Effect.all(
			{
				order_lines: ctx.query.order_lines({
					name: 'default',
					where: {
						product: { eq: input.product },
						reserved: { gt: '0' },
						order: { is: { direction: { eq: 'sales' }, active: { eq: true } } }
					},
					limit: 10_000,
					omit: ['product']
				}),
				warehouses: ctx.query.warehouses({ name: 'row', limit: 10_000 }),
				products: ctx.query.products({
					name: 'row',
					where: { id: { eq: input.product } },
					limit: 1
				}),
				sys_user: ctx.query.sys_user({ name: 'default', where: { id: { eq: asker } }, limit: 1 })
			},
			{ concurrency: 'unbounded' }
		);
		const regionOf = new Map(
			warehouses.rows.map((warehouse) => [warehouse.id, regionKeyOf(warehouse)])
		);
		// a reservation counts while its delivery is dated today or later
		const holders = new Set(
			order_lines.rows.flatMap(({ order, group }) => {
				const date = group?.estimated_delivery_date ?? order?.estimated_delivery_date ?? null;
				return order &&
					order.owner !== asker &&
					date !== null &&
					date >= ctx.today &&
					order.warehouse &&
					regionOf.get(order.warehouse) === input.region
					? [order.owner]
					: [];
			})
		);
		const [product] = products.rows;
		const [sender] = sys_user.rows;
		if (!product || !sender || holders.size === 0) return yield* ctx.refuse('errors.ask_nobody');
		const said = {
			sender: sender.name?.trim() || (sender.email ?? ''),
			quantity: input.quantity,
			product: product.name,
			region: regionLabelOf(input.region, warehouses.rows) ?? '',
			for_order: input.for_order
		};
		yield* ctx.notify(
			[...holders].map((holder) => ({
				to: [{ user: holder }],
				title: msg('notifications.stock.ask_title', said),
				description: msg('notifications.stock.ask_body', said),
				link: { path: `/app/operations/warehouse/stock?tab=stock&product=${product.id}` },
				// the same request said twice within the hour is told once
				once: `ask:${asker}:${holder}:${product.id}:${input.for_order}:${input.quantity}:${ctx.now.slice(0, 13)}`
			}))
		);
		return { notified: true };
	}
});
