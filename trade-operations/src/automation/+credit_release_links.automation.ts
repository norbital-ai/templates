import { automation, id_of, type Id } from '@norbital-ai/fuselage';
import { Effect, Schema } from 'effect';

const isOrderId = Schema.is(id_of('orders'));

/** Distinct valid order IDs referenced across a credit release's affected deliveries. */
const orderIdsOf = (
	deliveries: readonly { readonly order?: string | null }[] | undefined
): readonly Id<'orders'>[] => {
	const ids = new Set<Id<'orders'>>();
	for (const d of deliveries ?? []) {
		if (d.order != null && isOrderId(d.order)) ids.add(d.order);
	}
	return [...ids];
};

/**
 * Mirrors affected sales orders from each credit release into `credit_release_orders`.
 * Syncs write only their own model (`credit_releases`), so the join table follows via a write trigger.
 */
export default automation({
	description: 'automations.credit_release_links.description',
	on: [
		{ model: 'credit_releases', verbs: ['create'] },
		{ model: 'credit_releases', verbs: ['update'], changed: ['deliveries'] }
	],
	retry: { attempts: 3 },
	policies: ['credit_release_links'],
	run: function* (_input, ctx) {
		const ids =
			ctx.trigger.kind === 'system' && ctx.trigger.cause === 'write' && !ctx.trigger.overflow
				? [...new Set(ctx.trigger.changes.map(({ id }) => id))]
				: null;
		if (ids !== null && ids.length === 0) return;

		const releases = (yield* ctx.query.credit_releases({
			name: 'row',
			...(ids !== null ? { where: { id: { in: ids } }, limit: ids.length } : { limit: 5000 })
		})).rows;
		if (releases.length === 0) return;

		const releaseIds = releases.map(({ id }) => id);
		const candidateOrderIds = [
			...new Set(releases.flatMap(({ deliveries }) => orderIdsOf(deliveries)))
		];
		if (candidateOrderIds.length === 0) return;

		const { existing, liveOrders } = yield* Effect.all(
			{
				existing: ctx.query.credit_release_orders({
					name: 'row',
					where: { release: { in: releaseIds } },
					limit: 5000
				}),
				liveOrders: ctx.query.orders({
					name: 'row',
					where: { id: { in: candidateOrderIds } },
					limit: candidateOrderIds.length
				})
			},
			{ concurrency: 'unbounded' }
		);

		const knownPairs = new Set(existing.rows.map(({ release, order }) => `${release}:${order}`));
		const liveOrderIds = new Set(liveOrders.rows.map(({ id }) => id));
		const missing: { release: Id<'credit_releases'>; order: Id<'orders'> }[] = [];
		for (const release of releases) {
			for (const order of orderIdsOf(release.deliveries)) {
				if (!liveOrderIds.has(order)) continue;
				const key = `${release.id}:${order}`;
				if (knownPairs.has(key)) continue;
				knownPairs.add(key);
				missing.push({ release: release.id, order });
			}
		}
		if (missing.length > 0) yield* ctx.create.credit_release_orders(missing);
	}
});
