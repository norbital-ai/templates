import { automation } from '@norbital-ai/fuselage';
import { oldStock, staffOf, stockFindings, tell, tellDaily } from '../lib/daily-checks.js';
import { orderLogisticsTargets } from '../lib/logistics.js';
import { stockAvailabilityRead, stockParts } from '../lib/stock-availability.js';
import { addDays } from '../lib/stock-on-hand.js';
import { DEFAULT_CHECKS } from '../lib/workspace-defaults.js';

/**
 * Warns about stock and deliveries. Every morning each person hears, once per check, what is due soon, what is late,
 * which sales clash over stock, what will run short and which lots have grown old. During the day a change that makes a
 * new clash, or brings a coming one closer, is told at once.
 */
export default automation({
	description: 'automations.stock_checks.description',
	on: [
		{ cron: '0 8 * * *' },
		{ model: 'stock_snapshots', changed: ['on_hand'] },
		{ model: 'order_groups', changed: ['estimated_delivery_date'] },
		{
			model: 'order_lines',
			changed: ['product', 'quantity', 'shipped_quantity', 'line_closed', 'group']
		},
		{ model: 'orders', verbs: ['update'], changed: ['warehouse', 'linked', 'archived', 'kingdee'] }
	],
	// one save or one Kingdee page writes many rows: they are looked at together
	batch: '10s',
	policies: ['manager', 'daily_checks'],
	run: function* (_input, ctx) {
		const morning = ctx.trigger.kind === 'system' && ctx.trigger.cause === 'cron';
		const products = stockParts(yield* ctx.query(stockAvailabilityRead), ctx.today);
		const { commercial_settings, sys_user, sys_team } = yield* ctx.query({
			commercial_settings: {
				where: { code: { eq: 'default' } },
				fields: ['remind_days', 'old_stock_days'],
				limit: 1
			},
			sys_user: { where: { active: { eq: true } }, fields: ['team'], limit: 10_000 },
			sys_team: { fields: ['policies'], limit: 1000 }
		});
		const settings = commercial_settings.rows[0] ?? DEFAULT_CHECKS;
		const staff = staffOf(sys_user.rows, sys_team.rows);
		const until = addDays(ctx.today, settings.remind_days);
		const upcoming = morning
			? [
					...new Set(
						products.flatMap(({ lines }) =>
							lines.flatMap((line) =>
								line.direction === 'sales' && line.date >= ctx.today && line.date <= until
									? (line.orderId ?? [])
									: []
							)
						)
					)
				]
			: [];
		const { orders } = yield* ctx.query({
			orders: { where: { id: { in: upcoming } }, fields: ['logistics_handler'], limit: 10_000 }
		});
		const handlers = yield* orderLogisticsTargets(ctx, orders.rows);
		const found = stockFindings({
			today: ctx.today,
			remindDays: settings.remind_days,
			products,
			staff,
			handlers: (order) => {
				const named = handlers.get(order) ?? [];
				return named.length > 0 ? named : staff('logistics');
			}
		});
		yield* tell(ctx, 'clash_now', found.clash_now, morning);
		yield* tell(ctx, 'clash_coming', found.clash_coming, false);
		if (!morning) return;
		yield* tell(ctx, 'reminder', found.reminder, false);
		yield* tellDaily(ctx, 'late', found.late);
		yield* tellDaily(ctx, 'late_total', found.late_total);
		const { stock_snapshots } = yield* ctx.query({
			stock_snapshots: {
				where: { received_on: { is_null: false } },
				fields: ['lot_number', 'on_hand', 'unit', 'received_on'],
				product: { fields: ['name'] },
				limit: 10_000
			}
		});
		yield* tell(
			ctx,
			'old_stock',
			oldStock({
				today: ctx.today,
				limits: settings.old_stock_days,
				lots: stock_snapshots.rows,
				staff
			}),
			false
		);
	}
});
