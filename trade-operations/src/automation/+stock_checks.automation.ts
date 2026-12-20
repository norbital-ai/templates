import { automation, msg } from '@norbital-ai/fuselage';
import {
	oldStock,
	staffOf,
	stockFindings,
	tell,
	tellDaily,
	type Shortage
} from '../lib/daily-checks.js';
import { orderLogisticsTargets } from '../lib/logistics.js';
import { orderImpactOf } from '../lib/order-impact.js';
import { datedBefore } from '../lib/past-orders.js';
import { stockAvailabilityRead, stockParts } from '../lib/stock-availability.js';
import { addDays } from '../lib/quantities.js';
import { displayUnit, qtyToDisplay } from '../lib/unit-display.js';
import { DEFAULT_CHECKS } from '../lib/workspace-defaults.js';

/**
 * Works out every product's projection again and tells what it finds. Whenever an order, a reservation or Kingdee's
 * stock changes: each delivery that became short, or short by more, and each region where more is reserved than Kingdee
 * holds. Every morning as well: what is due soon, what was not fulfilled by its date, which rows need putting right and
 * which lots have grown old, and the reservations whose date passed are let go.
 */
export default automation({
	description: 'automations.stock_checks.description',
	on: [
		{ cron: '0 8 * * *' },
		{ model: 'stock_snapshots', changed: ['on_hand'] },
		// a new batch says nothing until it has lines, and those start a run that knows them
		{ model: 'order_groups', verbs: ['update'], changed: ['estimated_delivery_date'] },
		{
			model: 'order_lines',
			changed: ['product', 'quantity', 'shipped_quantity', 'line_closed', 'group', 'reserved']
		},
		{ model: 'orders', verbs: ['update'], changed: ['warehouse', 'linked', 'archived', 'kingdee'] }
	],
	// one save or one Kingdee page writes many rows: they are looked at together
	batch: '10s',
	policies: ['reports', 'daily_checks'],
	run: function* (_input, ctx) {
		const { trigger } = ctx;
		const morning = trigger.kind === 'system' && trigger.cause === 'cron';
		const written =
			trigger.kind === 'system' && trigger.cause === 'write' && !trigger.overflow ? trigger : null;
		const book = yield* ctx.query(stockAvailabilityRead);
		const parts = stockParts(book);
		const {
			commercial_settings,
			sys_user,
			sys_team,
			orders: changed,
			stock_snapshots: restocked
		} = yield* ctx.query({
			commercial_settings: {
				where: { code: { eq: 'default' } },
				fields: ['remind_days', 'old_stock_days'],
				limit: 1
			},
			sys_user: { where: { active: { eq: true } }, fields: ['team', 'admin'], limit: 10_000 },
			sys_team: { fields: ['policies'], limit: 1000 },
			// what started this run: a delivery that became short is told with what took its goods
			orders: {
				where:
					written?.model === 'orders'
						? { id: { in: [...written.records] } }
						: written?.model === 'order_lines'
							? { lines: { some: { id: { in: [...written.records] } } } }
							: written?.model === 'order_groups'
								? { groups: { some: { id: { in: [...written.records] } } } }
								: { id: { in: [] } },
				fields: ['number', 'direction'],
				lines: { fields: ['product'], limit: 1000 },
				limit: 20
			},
			stock_snapshots: {
				where: { id: { in: written?.model === 'stock_snapshots' ? [...written.records] : [] } },
				fields: ['product'],
				limit: 10_000
			}
		});
		const settings = commercial_settings.rows[0] ?? DEFAULT_CHECKS;
		const staff = staffOf(sys_user.rows, sys_team.rows);
		const until = addDays(ctx.today, settings.remind_days);
		const upcoming = morning
			? [
					...new Set(
						parts.products.flatMap(({ lines }) =>
							lines.flatMap((line) =>
								line.direction === 'sales' &&
								line.date !== null &&
								line.date >= ctx.today &&
								line.date <= until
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
			parts,
			staff,
			admins: sys_user.rows.flatMap(({ id, admin }) => (admin ? [id] : [])),
			handlers: (order) => {
				const named = handlers.get(order) ?? [];
				return named.length > 0 ? named : staff('logistics');
			}
		});
		// a shortage may be older than what started this run, so only what can have made it is named: a sales order that
		// leaves it short, or a purchase or a lot of its product
		const causes = changed.rows.map(({ id, number, direction, lines }) => {
			const made: ReadonlySet<string> = new Set(
				direction === 'sales'
					? orderImpactOf(
							book,
							{ order: id, written: null },
							{ today: ctx.today, now: Date.parse(ctx.now) }
						).affected.flatMap(({ part, delivery }) =>
							part === 'short' ? delivery.line.lineId : []
						)
					: lines.map(({ product }) => product)
			);
			return { name: number, made };
		});
		// a lot that is gone cannot say of which product it was
		const gone =
			written?.model === 'stock_snapshots' && restocked.rows.length < written.records.length;
		const lots = new Set(restocked.rows.map(({ product }) => product));
		const causeOf = ({ subject, product }: Shortage) =>
			[
				...(gone || lots.has(product) ? ['Kingdee'] : []),
				...causes.flatMap(({ name, made }) => (made.has(subject) || made.has(product) ? name : []))
			].join(', ');
		yield* tell(
			ctx,
			'short',
			found.short.map((shortage) => {
				const cause = causeOf(shortage);
				return cause ? { ...shortage, lines: [...shortage.lines, `    ← ${cause}`] } : shortage;
			}),
			false
		);
		yield* tell(ctx, 'reserved_short', found.reserved_short, morning);
		yield* tell(ctx, 'unplaced', found.unplaced, false);
		yield* tell(ctx, 'unreadable', found.unreadable, false);
		if (!morning) return;
		yield* tell(ctx, 'reminder', found.reminder, false);
		yield* tellDaily(ctx, 'late', found.late);
		yield* tellDaily(ctx, 'late_total', found.late_total);
		yield* tellDaily(ctx, 'late_purchase', found.late_purchase);
		yield* tellDaily(ctx, 'no_date', found.no_date);
		yield* tellDaily(ctx, 'no_warehouse', found.no_warehouse);
		yield* tellDaily(ctx, 'unaudited', found.unaudited);
		yield* tellDaily(ctx, 'no_quantity', found.no_quantity);
		const { stock_snapshots, order_lines: lapsed } = yield* ctx.query({
			stock_snapshots: {
				where: { received_on: { is_null: false } },
				fields: ['lot_number', 'on_hand', 'unit', 'received_on'],
				product: { fields: ['name'] },
				limit: 10_000
			},
			// a reservation counts while its batch is dated today or later
			order_lines: {
				output: 'schedule',
				where: {
					reserved: { gt: '0' },
					order: { is: { active: { eq: true } } },
					...datedBefore(ctx.today)
				},
				fields: ['revision', 'reserved', 'unit', 'product_name'],
				order: { fields: ['number', 'owner'] },
				limit: 10_000
			}
		});
		const expired = lapsed.rows;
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
		if (expired.length === 0) return;
		yield* ctx.notify(
			[...Map.groupBy(expired, ({ order }) => order?.owner)].flatMap(([user, lines]) =>
				user
					? [
							{
								to: [{ user }],
								title: msg('notifications.checks.reservation_ended_title', { count: lines.length }),
								description: msg('notifications.checks.reservation_ended_body', {
									items: lines
										.map(
											({ order, product_name, reserved, unit }) =>
												`${order?.number ?? ''} · ${product_name} · ${qtyToDisplay(reserved, unit) ?? reserved} ${displayUnit(unit, 'en') || unit}`
										)
										.join('\n')
								}),
								link: { path: '/app/operations/trade/orders?tab=plan' },
								once: `${trigger.id}:reservation_ended:${user}`
							}
						]
					: []
			)
		);
		yield* ctx.act({
			'order_lines.update': expired.map(({ id, revision }) => ({
				target: { id, revision },
				set: { reserved: '0' }
			}))
		});
	}
});
