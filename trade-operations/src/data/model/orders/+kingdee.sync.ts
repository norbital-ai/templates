import { orderWriter, readKingdeeOrders } from '../../../integration/kingdee/orders.js';
import { sync } from '@norbital-ai/fuselage';

// The Kingdee SO or PO: the read mirrors its header, the write creates it or changes its lines.
export default sync('orders', 'kingdee', {
	with: 'kingdee',
	policies: ['kingdee_sync'],
	every: '5min',
	read: function* ({ cursor, instance, local_unchanged }, ctx) {
		return yield* readKingdeeOrders(instance, cursor, ctx, local_unchanged);
	},
	write: function* (changes, ctx) {
		const writer = yield* orderWriter(
			changes.flatMap(({ op, row }) => (op === 'delete' ? [] : [row.id])),
			ctx
		);
		const acks = [];
		for (const { op, row, instance, changed } of changes) {
			if (op === 'delete') {
				acks.push(null);
				continue;
			}
			// no `$version`: the read brings the order's own state back, which this order does not hold yet
			const sent = yield* writer.send(row.id, instance, changed.includes('trade'));
			acks.push(
				sent === null
					? null
					: 'failed' in sent
						? { id: row.id, failed: sent.failed }
						: { id: row.id, $id: sent.$id }
			);
		}
		return acks;
	}
});
