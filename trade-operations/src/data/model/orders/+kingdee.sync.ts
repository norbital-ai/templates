import { orderWriter, readKingdeeOrders } from '../../../integration/kingdee/orders.js';
import { sync } from '@norbital-ai/fuselage';

// What Kingdee holds of an order it already has; its lines go by their own sync.
const held: readonly string[] = [
	'party',
	'owner',
	'logistics_handler',
	'ordered_on',
	'currency',
	'estimated_delivery_date',
	'payment_terms',
	'trade',
	'party_order_no',
	'kingdee_action'
];

// The Kingdee SO or PO: the read mirrors its header, the write creates it or changes it.
export default sync('orders', 'kingdee', {
	with: 'kingdee',
	policies: ['kingdee_sync'],
	// Kingdee owns mapped snapshots. Only committed edits may amend them.
	initialize: 'unbound',
	// Each amendment can observe a family, submit and annotate it within the guest call budget.
	batch: 3,
	read: function* ({ cursor, instance, local_unchanged }, ctx) {
		return yield* readKingdeeOrders(instance, cursor, ctx, local_unchanged);
	},
	write: function* (changes, ctx) {
		const outgoing = changes.filter(
			({ op, row, changed }) =>
				op !== 'delete' &&
				row.linked &&
				(!row.kingdee || changed.some((field) => held.includes(field)))
		);
		if (!outgoing.length) return;
		const writer = yield* orderWriter(
			outgoing.map(({ row }) => row.id),
			ctx
		);
		const acks = [];
		for (const { row, instance, changed } of outgoing) {
			// no `$version`: the read brings the order's own state back, which this order does not hold yet
			const sent = yield* writer.send(row.id, instance, changed);
			if (sent !== null)
				acks.push(
					'failed' in sent ? { id: row.id, failed: sent.failed } : { id: row.id, $id: sent.$id }
				);
		}
		return acks;
	}
});
