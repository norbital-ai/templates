import { automation } from '@norbital-ai/fuselage';
import { orderLogisticsTargets } from '../lib/logistics.js';
import { orderImpactOf } from '../lib/order-impact.js';
import { datedBefore } from '../lib/past-orders.js';
import { accountsRead, agedEntries } from '../lib/reports/accounts.js';
import { stockAvailability, stockAvailabilityRead } from '../lib/stock-availability.js';
import {
	atOnce,
	everyMorning,
	oldMoney,
	oldStock,
	staffOf,
	tell,
	tellAttention,
	upcomingOrders,
	type Shortage
} from '../lib/warnings.js';
import { DEFAULT_CHECKS } from '../lib/workspace-defaults.js';

/**
 * The workspace's one background job: it tells people what is wrong and changes nothing they decide. Whenever an order,
 * a reservation or Kingdee's stock changes it works the projection out again, and tells at once of each delivery that
 * became short, or short by more, and of reserved goods that are gone. Every morning it tells the rest: what is due
 * soon, what was not fulfilled by its date, which rows need putting right, old stock and unpaid invoices.
 */
export default automation({
	description: 'automations.warnings.description',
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
	policies: ['reports', 'warnings'],
	run: function* (_input, ctx) {
		const { trigger, today } = ctx;
		const morning = trigger.kind === 'system' && trigger.cause === 'cron';
		const written =
			trigger.kind === 'system' && trigger.cause === 'write' && !trigger.overflow ? trigger : null;
		const changed = written?.records ?? [];
		const now = Date.parse(ctx.now);
		const book = yield* ctx.query(stockAvailabilityRead);
		const stock = stockAvailability(book, { today, now });
		const { commercial_settings, sys_user, sys_team, orders, stock_snapshots } = yield* ctx.query({
			commercial_settings: {
				where: { code: { eq: 'default' } },
				fields: ['remind_days', 'old_stock_days', 'overdue_days'],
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
		const admins = sys_user.rows.flatMap(({ id, admin }) => (admin ? [id] : []));
		yield* tellAttention(ctx, book.sys_integration.rows, admins);

		// a shortage may be older than what started this run, so only what can have made it is named: a sales order that
		// leaves it short, or a purchase or a lot of its product
		const causes = orders.rows.map(({ id, number, direction, lines }) => {
			const made: ReadonlySet<string> = new Set(
				direction === 'sales'
					? orderImpactOf(book, { order: id, written: null }, { today, now }).affected.flatMap(
							({ part, delivery }) => (part === 'short' ? delivery.line.lineId : [])
						)
					: lines.map(({ product }) => product)
			);
			return { name: number, made };
		});
		// a lot that is gone cannot say of which product it was
		const gone =
			written?.model === 'stock_snapshots' && stock_snapshots.rows.length < changed.length;
		const lots = new Set(stock_snapshots.rows.map(({ product }) => product));
		const caused = (shortage: Shortage): Shortage => {
			const by = [
				...(gone || lots.has(shortage.product) ? ['Kingdee'] : []),
				...causes.flatMap(({ name, made }) =>
					made.has(shortage.subject) || made.has(shortage.product) ? name : []
				)
			];
			return by.length > 0 ? { ...shortage, under: [`← ${by.join(', ')}`] } : shortage;
		};
		const { short, reserved_short } = atOnce(stock, staff);
		yield* tell(ctx, { short: short.map(caused), reserved_short }, morning);
		if (!morning) return;

		const {
			orders: due,
			stock_snapshots: held,
			order_lines: lapsed
		} = yield* ctx.query({
			orders: {
				where: { id: { in: upcomingOrders(stock, today, settings.remind_days) } },
				fields: ['logistics_handler'],
				limit: 10_000
			},
			stock_snapshots: {
				where: { received_on: { is_null: false } },
				fields: ['lot_number', 'on_hand', 'unit', 'received_on'],
				product: { fields: ['name'] },
				limit: 10_000
			},
			// a reservation counts while its batch is dated today or later: what is left of one is cleared away
			order_lines: {
				output: 'schedule',
				where: { reserved: { gt: '0' }, ...datedBefore(today) },
				fields: ['revision'],
				limit: 10_000
			}
		});
		const named = yield* orderLogisticsTargets(ctx, due.rows);
		yield* tell(
			ctx,
			{
				...everyMorning({
					today,
					remindDays: settings.remind_days,
					stock,
					staff,
					admins,
					handlers: new Map(
						due.rows.map(({ id }) => {
							const own = named.get(id) ?? [];
							return [id, own.length > 0 ? own : staff('logistics')];
						})
					)
				}),
				old_stock: oldStock({ today, limits: settings.old_stock_days, lots: held.rows, staff })
			},
			morning
		);
		if (lapsed.rows.length > 0)
			yield* ctx.act({
				'order_lines.update': lapsed.rows.map(({ id, revision }) => ({
					target: { id, revision },
					set: { reserved: '0' }
				}))
			});

		const { account_entries: owed } = yield* ctx.query(accountsRead('sales', today));
		yield* tell(
			ctx,
			{
				old_money: oldMoney({
					today,
					limits: settings.overdue_days,
					entries: agedEntries(owed.rows, today),
					staff
				})
			},
			morning
		);
	}
});
