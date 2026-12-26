import { Effect } from 'effect';
import { model } from '@norbital-ai/fuselage';
import {
	amount,
	orderActions,
	orderLabels,
	orderNews,
	staffOf
} from '../../../lib/order-notices.js';

/**
 * What was done to orders and nobody has been told yet. Taking it off the list tells it, in the app and by email: one
 * notice for each kind of action, however many orders and saves it covers. Whoever did it does not hear of it.
 */
export default model('order_changes', {
	description: 'models.order_changes.description',
	record_label: 'record.action',
	fields: {
		action: { kind: 'enum', values: [...orderActions] },
		// who did it, and so does not hear of it; none for Kingdee
		by: { kind: 'ref', to: 'sys_user', optional: true },
		order: { kind: 'ref', to: 'orders', optional: true, on_delete: 'cascade' },
		release: { kind: 'ref', to: 'credit_releases', optional: true, on_delete: 'cascade' },
		facts: { kind: 'text', many: true, default: [] },
		former_owner: { kind: 'ref', to: 'sys_user', optional: true },
		// what an order that is gone, or a delivery without one here, was called
		named: { kind: 'text', optional: true },
		// the order as text where it is gone, so that everyone who took part in its end is known together
		subject: { kind: 'text', optional: true },
		// noted only to say that `by` took part in what an approval let stand: it tells nobody anything
		silent: { kind: 'bool', default: false }
	},
	queries: { default: { fields: 'all' } },
	create: { fields: 'all' },
	delete: {
		effect: function* (gone, ctx) {
			const changes = gone
				.map(({ before }) => before)
				.toSorted((a, b) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id));
			const [first] = changes;
			// an order deleted for good takes its changes with it: its own deletion is told
			if (!first) return;
			const ids = [...new Set(changes.flatMap(({ order }) => order ?? []))];
			const { orders, sys_user, sys_team } = yield* Effect.all(
				{
					orders: ctx.query.orders({
						name: 'told',
						where: { id: { in: ids } },
						limit: Math.max(1, ids.length)
					}),
					sys_user: ctx.query.sys_user({
						name: 'default',
						where: { active: { eq: true } },
						limit: 10_000
					}),
					sys_team: ctx.query.sys_team({ name: 'default', limit: 1000 })
				},
				{ concurrency: 'unbounded' }
			);
			const labels = yield* orderLabels(ctx, orders.rows, sys_user.rows);
			const news = orderNews(
				changes,
				new Map(
					orders.rows.flatMap(({ id, owner, lines }) => {
						const label = labels.get(id);
						return label
							? [
									[
										id,
										{
											id,
											owner,
											label,
											deliveries: lines
												.map(({ product_name, quantity, unit, group }) =>
													[
														group?.estimated_delivery_date,
														`${product_name} ${amount(quantity, unit)}`
													]
														.filter(Boolean)
														.join(' · ')
												)
												.toSorted()
										}
									] as const
								]
							: [];
					})
				),
				staffOf(sys_user.rows, sys_team.rows)
			);
			if (news.length > 0)
				yield* ctx.notify(
					news.map(({ action, user, ...notice }) => ({
						to: [{ user }],
						...notice,
						via: ['email' as const],
						// a change leaves the list once: a retry says nothing twice
						once: `${first.id}:${action}:${user}`
					}))
				);
		}
	}
});
