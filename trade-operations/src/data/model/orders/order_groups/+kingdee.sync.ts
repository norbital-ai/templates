import { sync } from '@norbital-ai/fuselage';
import type { Effect } from 'effect';
import { orderWriter, readKingdeeOrderGroups } from '../../../../integration/kingdee/orders.js';

// Dated delivery/arrival batches synced 1:1 with Kingdee `SEOrderEntry.FDate` / `POOrderEntry.FDate`.
export default sync('order_groups', 'kingdee', {
	with: 'kingdee',
	policies: ['kingdee_sync'],
	initialize: 'unbound',
	batch: 3,
	read: function* ({ cursor, instance, local_unchanged }, ctx) {
		return yield* readKingdeeOrderGroups(instance, cursor, ctx, local_unchanged);
	},
	write: function* (changes, ctx) {
		// a new batch goes to Kingdee with the lines put in it
		const dated = changes.filter(
			({ op, changed }) =>
				op !== 'delete' && changed.includes('estimated_delivery_date') && !changed.includes('order')
		);
		if (dated.length === 0) return;
		const writer = yield* orderWriter(
			dated.map(({ row }) => row.order),
			ctx
		);
		const orders = new Map<string, Effect.Success<ReturnType<(typeof writer)['send']>>>();
		const acks = [];
		for (const { row, instance } of dated) {
			const key = `${instance}:${row.order}`;
			const known = orders.get(key);
			const sent = known === undefined ? yield* writer.send(row.order, instance) : known;
			orders.set(key, sent);
			if (sent === null) continue;
			const ack = 'failed' in sent ? { failed: sent.failed } : writer.groupAck(row, sent);
			// `null`: Kingdee holds no line of the batch, so there was nothing to send
			if (ack !== null) acks.push({ id: row.id, ...ack });
		}
		return acks;
	}
});
