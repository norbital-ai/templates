import { type Id, sync } from '@norbital-ai/fuselage';
import type { Effect } from 'effect';
import { orderWriter, readKingdeeOrderLines } from '../../../../integration/kingdee/orders.js';
import { keepStockLocks } from '../../../../integration/kingdee/stock-locks.js';

// The Kingdee SO's or PO's lines: the read mirrors each entry, a write sends the whole order. What is reserved for a
// line goes to Kingdee as its own stock lock, where the connection asks for that (`keepStockLocks`).
export default sync('order_lines', 'kingdee', {
	with: 'kingdee',
	policies: ['kingdee_sync'],
	every: '5min',
	// Kingdee owns mapped snapshots. Only committed edits may amend them.
	initialize: 'unbound',
	// Each amendment can observe a family, submit and annotate it within the guest call budget.
	batch: 3,
	read: function* ({ cursor, instance, local_unchanged }, ctx) {
		const page = yield* readKingdeeOrderLines(instance, cursor, ctx, local_unchanged);
		if (page.more) return page;
		const locks = yield* keepStockLocks(instance, ctx);
		return locks === null || locks.checked
			? page
			: { ...page, health: { state: 'attention', code: 'lockOff' } as const };
	},
	write: function* (all, ctx) {
		const local = (change: (typeof all)[number]) =>
			change.op === 'update' && change.changed.every((field) => field === 'reserved');
		const changes = all.filter((change) => !local(change));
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
		const placed = new Map<string, { readonly order: string; readonly entry: string }>();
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
			if (sent !== null && 'fid' in sent && entry)
				placed.set(row.id, { order: sent.fid, entry: entry.entry });
			acks.push(
				sent !== null && 'failed' in sent
					? { id: row.id, failed: sent.failed }
					: op === 'delete' || sent === null || !entry
						? null
						: { id: row.id, $id: `${sent.$id}:${entry.entry}` }
			);
		}
		const reserves = all.some(({ op, row, changed }) =>
			op === 'update' ? changed.includes('reserved') : Number(row.reserved) > 0
		);
		if (reserves)
			for (const ledger of new Set(all.map(({ instance }) => instance)))
				yield* keepStockLocks(ledger, ctx, placed);
		return acks;
	}
});
