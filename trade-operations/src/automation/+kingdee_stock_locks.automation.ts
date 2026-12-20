import { automation, instance_id } from '@norbital-ai/fuselage';
import { kingdeeLockTarget } from '../integration/kingdee/configuration.js';
import { syncStockLocks, type Wanted } from '../integration/kingdee/stock-locks.js';
import { tell } from '../lib/daily-checks.js';
import { regionKeyOf } from '../lib/quantities.js';

/**
 * Keeps Kingdee's own stock locks equal to the reservations here, so the Kingdee program refuses a DO that would take
 * reserved goods for another order. It runs whenever a reservation or what it rests on changes, whenever Kingdee's
 * stock moves, and after midnight, when a reservation whose date passed lets go. It owns every sales-order lock of the
 * ledger, so it runs only where the connection switches it on, for one workspace of each Kingdee database.
 */
export default automation({
	description: 'automations.kingdee_stock_locks.description',
	on: [
		{ cron: '10 0 * * *' },
		{ model: 'order_lines', changed: ['reserved', 'source_entry_id'] },
		{ model: 'order_groups', changed: ['estimated_delivery_date'] },
		{ model: 'orders', verbs: ['update'], changed: ['warehouse', 'archived', 'kingdee'] },
		{ model: 'stock_snapshots', changed: ['on_hand'] }
	],
	batch: '10s',
	policies: ['kingdee_sync', 'daily_checks'],
	run: function* (_input, ctx) {
		const { order_lines, warehouses, sys_integration, sys_user } = yield* ctx.query({
			// a reservation counts while its day, its batch's or else its order's, is today or later; a line gets its lock
			// once Kingdee holds its row
			order_lines: {
				where: {
					reserved: { gt: '0' },
					source_entry_id: { is_null: false },
					or: [
						{ group: { is: { estimated_delivery_date: { gte: ctx.today } } } },
						{
							group: { is_null: true },
							order: { is: { estimated_delivery_date: { gte: ctx.today } } }
						}
					]
				},
				fields: ['reserved', 'source_entry_id'],
				order: { fields: ['ledger', 'warehouse', 'voided', 'kingdee'] },
				limit: 10_000
			},
			warehouses: { fields: ['source', 'external_code', 'group_code'], limit: 10_000 },
			sys_integration: {
				where: { integration: { eq: 'kingdee' }, active: { eq: true } },
				fields: ['integration', 'configuration'],
				limit: 100
			},
			sys_user: { where: { admin: { eq: true }, active: { eq: true } }, fields: ['id'] }
		});
		const regionOf = new Map(warehouses.rows.map((row) => [row.id, regionKeyOf(row)]));
		const off = [];
		for (const ledger of sys_integration.rows) {
			const target = kingdeeLockTarget(ledger.configuration);
			if (!target) continue;
			const wanted = order_lines.rows.flatMap(({ reserved, source_entry_id, order }): Wanted[] => {
				// an order that is archived, voided or closed has let go of its goods
				if (!order || order.ledger !== ledger.id || order.voided || !source_entry_id) return [];
				if (!order.kingdee || order.kingdee.closed) return [];
				const region = order.warehouse ? regionOf.get(order.warehouse) : undefined;
				return region
					? [
							{
								order: order.kingdee.fid,
								entry: source_entry_id,
								quantity: reserved,
								warehouses: warehouses.rows
									.filter((row) => row.source === ledger.id && regionOf.get(row.id) === region)
									.map((row) => row.external_code)
							}
						]
					: [];
			});
			const instance = instance_id('kingdee', ledger);
			const kept = yield* syncStockLocks(
				{ request: (op) => ctx.request(instance, op) },
				target,
				wanted
			);
			// with the setting off, Kingdee checks no lock: the reservations stop nothing there
			if (!kept.switched_on && wanted.length > 0) off.push(ledger.id);
		}
		yield* tell(
			ctx,
			'lock_off',
			off.map((ledger) => ({
				subject: ledger,
				stage: ctx.today,
				lines: [],
				people: sys_user.rows.map(({ id }) => id)
			})),
			false
		);
	}
});
