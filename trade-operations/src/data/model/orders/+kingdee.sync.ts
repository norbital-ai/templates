import { pushOrder, readKingdeeOrders } from '../../../integration/kingdee/orders.js';
import { sync } from '@norbital-ai/fuselage';

// The Kingdee SO or PO: the read mirrors its header, the write creates it or changes its lines.
export default sync('orders', 'kingdee', {
	with: 'kingdee',
	policies: ['kingdee_sync'],
	every: '10min',
	read: function* ({ cursor, instance, local_unchanged }, ctx) {
		return yield* readKingdeeOrders(instance, cursor, ctx, local_unchanged);
	},
	write: function* (changes, ctx) {
		const acks = [];
		for (const { op, row, instance } of changes) {
			if (op === 'delete') {
				acks.push(null);
				continue;
			}
			// no `$version`: the read brings the order's own state back, which this order does not hold yet
			const written = yield* pushOrder(row.id, instance, ctx);
			acks.push(written ? { id: row.id, $id: written.$id } : null);
		}
		return acks;
	}
});
