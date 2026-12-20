import { type Id, sync } from '@norbital-ai/fuselage';
import type { Effect } from 'effect';
import { orderWriter, readKingdeeOrderLines } from '../../../../integration/kingdee/orders.js';

// The Kingdee SO's or PO's lines: the read mirrors each entry, a write sends the whole order.
export default sync('order_lines', 'kingdee', {
	with: 'kingdee',
	policies: ['kingdee_sync'],
	every: '5min',
	// Kingdee owns mapped snapshots. Only committed edits may amend them.
	initialize: 'unbound',
	// Each amendment can observe a family, submit and annotate it within the guest call budget.
	batch: 3,
	read: function* ({ cursor, instance, local_unchanged }, ctx) {
		return yield* readKingdeeOrderLines(instance, cursor, ctx, local_unchanged);
	},
	write: function* (all, ctx) {
		// what is reserved for a line is this workspace's own: Kingdee holds it as a stock lock, never on its SO
		const local = (change: (typeof all)[number]) =>
			change.op === 'update' && change.changed.every((field) => field === 'reserved');
		const changes = all.filter((change) => !local(change));
		if (changes.length === 0) return all.map(() => null);
		const removed = new Map<Id<'orders'>, Set<string>>();
		for (const { op, row } of changes)
			if (op === 'delete' && row.source_entry_id)
				removed.set(row.order, (removed.get(row.order) ?? new Set()).add(row.source_entry_id));
		const writer = yield* orderWriter(
			changes.map(({ row }) => row.order),
			ctx,
			removed,
			new Map(changes.map(({ row, changed }) => [row.id, changed]))
		);
		// an order's lines go once, together
		const orders = new Map<string, Effect.Success<ReturnType<(typeof writer)['send']>>>();
		const acks = [];
		for (const change of all) {
			if (local(change)) {
				acks.push(null);
				continue;
			}
			const { op, row, instance } = change;
			if (op === 'create') {
				const imported = writer.importedLineId(row);
				if (imported) {
					acks.push({ id: row.id, $id: imported });
					continue;
				}
			}
			const key = `${instance}:${row.order}`;
			const known = orders.get(key);
			const sent = known === undefined ? yield* writer.send(row.order, instance) : known;
			orders.set(key, sent);
			const entry =
				sent !== null && 'lines' in sent
					? sent.lines.find((line) => line.line === row.id)
					: undefined;
			acks.push(
				sent !== null && 'failed' in sent
					? { id: row.id, failed: sent.failed }
					: op === 'delete' || sent === null || !entry
						? null
						: { id: row.id, $id: `${sent.$id}:${entry.entry}` }
			);
		}
		return acks;
	}
});
