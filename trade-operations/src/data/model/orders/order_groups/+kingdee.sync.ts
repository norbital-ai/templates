import { sync } from '@norbital-ai/fuselage';
import type { Effect } from 'effect';
import { orderWriter, readKingdeeOrderGroups } from '../../../../integration/kingdee/orders.js';

// Dated delivery/arrival batches synced 1:1 with Kingdee `SEOrderEntry.FDate` / `POOrderEntry.FDate`.
export default sync('order_groups', 'kingdee', {
	with: 'kingdee',
	policies: ['kingdee_sync'],
	every: '5min',
	initialize: 'unbound',
	batch: 3,
	read: function* ({ cursor, instance, local_unchanged }, ctx) {
		return yield* readKingdeeOrderGroups(instance, cursor, ctx, local_unchanged);
	},
	write: function* (changes, ctx) {
		const dateEdits = changes.filter(
			({ op, changed }) => op === 'update' && changed.includes('estimated_delivery_date')
		);
		if (dateEdits.length === 0) return;
		const writer = yield* orderWriter(
			dateEdits.map(({ row }) => row.order),
			ctx
		);
		const orders = new Map<string, Effect.Success<ReturnType<(typeof writer)['send']>>>();
		const acks = [];
		for (const { row, instance } of dateEdits) {
			const key = `${instance}:${row.order}`;
			const known = orders.get(key);
			const sent =
				known === undefined
					? yield* writer.send(
							row.order,
							instance,
							dateEdits.flatMap((edit) => (edit.row.order === row.order ? [edit.row.id] : []))
						)
					: known;
			orders.set(key, sent);
			acks.push(
				sent !== null && 'failed' in sent
					? { id: row.id, failed: sent.failed }
					: sent === null
						? null
						: { id: row.id, $id: `${sent.$id}:group:${row.estimated_delivery_date}` }
			);
		}
		return acks;
	}
});
