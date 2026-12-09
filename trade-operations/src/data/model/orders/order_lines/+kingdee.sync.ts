import { sync } from '@norbital-ai/fuselage';
import { orderWriter, readKingdeeOrderLines } from '../../../../integration/kingdee/orders.js';

// The Kingdee SO's or PO's lines: the read mirrors each entry, a write sends the whole order.
export default sync('order_lines', 'kingdee', {
	with: 'kingdee',
	policies: ['kingdee_sync'],
	every: '10min',
	read: function* ({ cursor, instance, local_unchanged }, ctx) {
		return yield* readKingdeeOrderLines(instance, cursor, ctx, local_unchanged);
	},
	write: function* (changes, ctx) {
		const writer = yield* orderWriter(
			changes.map(({ row }) => row.order),
			ctx
		);
		const pushed = new Map<
			string,
			{
				readonly $id: string;
				readonly lines: readonly { readonly line: string | undefined; readonly entry: string }[];
			} | null
		>();
		const acks = [];
		for (const { op, row, instance } of changes) {
			if (op === 'create') {
				const imported = writer.importedLineId(row);
				if (imported) {
					acks.push({ id: row.id, $id: imported });
					continue;
				}
			}
			const key = `${instance}:${row.order}`;
			const written = pushed.has(key)
				? (pushed.get(key) ?? null)
				: yield* writer.push(row.order, instance);
			if (!pushed.has(key)) pushed.set(key, written);
			const entry = written?.lines.find((line) => line.line === row.id);
			acks.push(
				op === 'delete' || !written || !entry
					? null
					: { id: row.id, $id: `${written.$id}:${entry.entry}` }
			);
		}
		return acks;
	}
});
