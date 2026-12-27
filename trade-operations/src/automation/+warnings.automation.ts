import { Decimal, automation, msg } from '@norbital-ai/fuselage';
import { BigDecimal, Effect, Hash } from 'effect';
import { moneyFirst } from '../lib/contract-terms.js';
import { orderLabels, staffOf, tableRows } from '../lib/order-notices.js';
import { datedBefore } from '../lib/past-orders.js';
import { currencyDigits } from '../lib/purchase-listing.js';
import { accountsRead, agedAccounts, agedEntries } from '../lib/reports/accounts.js';
import { decimal } from '../lib/reports/trade-line.js';
import { stockAvailability, stockReads } from '../lib/stock-availability.js';
import {
	against,
	alertNotices,
	everyMorning,
	flips,
	oldMoney,
	oldStock,
	ordersDue,
	remember,
	tellAttention,
	unprepaid,
	type Findings
} from '../lib/warnings.js';
import { DEFAULT_CHECKS } from '../lib/workspace-defaults.js';

/**
 * Alerts, and nothing they tell of is changed here (except clearing lapsed reservations whose delivery date has passed).
 * Whenever an approved order, a reservation or Kingdee's stock changes — or the moment a planned delivery or purchase
 * date passes midnight via declarative `time` triggers (no cron polling) — it works the projection out again, and tells
 * of the orders that can no longer be fulfilled, or can again. Every morning at 08:00 it sends the daily reminder digest
 * (orders due soon without goods or without a delivery order, late orders needing new dates, old stock, and overdue
 * deposits/invoices). Each person hears of all their orders in one notice, in the app and by email.
 */
export default automation({
	description: 'automations.warnings.description',
	on: [
		{ cron: '0 8 * * *' },
		// Zero-cron day-rollover timers: fire at 00:00 the day after a batch or unbatched order's planned date
		// so late POs and late SOs immediately trigger projection-flip notifications and clear lapsed reservations.
		{
			model: 'order_groups',
			at: 'estimated_delivery_date',
			offset: '1d',
			time: '00:00'
		},
		{
			model: 'orders',
			at: 'estimated_delivery_date',
			offset: '1d',
			time: '00:00',
			where: { archived: { eq: false } }
		},
		{ model: 'stock_snapshots', changed: ['on_hand'] },
		// a new batch says nothing until it has lines, and those start a run that knows them
		{ model: 'order_groups', verbs: ['update'], changed: ['estimated_delivery_date'] },
		{
			model: 'order_lines',
			changed: ['product', 'quantity', 'shipped_quantity', 'line_closed', 'group', 'reserved']
		},
		{
			model: 'orders',
			verbs: ['update'],
			// a line with no batch is due on its order's date
			changed: ['warehouse', 'linked', 'archived', 'kingdee', 'estimated_delivery_date']
		},
		// the orders only Kingdee holds take from the same stock
		{ model: 'source_stock_commitments', changed: ['entries'] }
	],
	// one save or one Kingdee page writes many rows: they are looked at together
	batch: '10s',
	// an order that changes while this runs refuses what it writes: it looks again
	retry: { attempts: 3 },
	policies: ['reports', 'warnings'],
	run: function* (_input, ctx) {
		const { trigger, today } = ctx;
		const morning =
			(trigger.kind === 'system' && trigger.cause === 'cron') || trigger.kind === 'person';
		const rollover = trigger.kind === 'system' && trigger.cause === 'time';
		const clearLapsedReservations = function* () {
			const lapsed = yield* ctx.query.order_lines({
				name: 'schedule',
				as_of: 'approved',
				where: { reserved: { gt: '0' }, ...datedBefore(today) },
				limit: 10_000
			});
			if (lapsed.rows.length === 0) return;
			// a line waiting for approval, or one of an order that is, takes no write but its request's: it goes once decided
			const orderIds = [...new Set(lapsed.rows.flatMap(({ order }) => order?.id ?? []))];
			const theirs =
				orderIds.length > 0
					? yield* ctx.query.orders({
							name: 'row',
							where: { id: { in: orderIds } },
							limit: orderIds.length
						})
					: { rows: [] };
			const waiting = new Set(theirs.rows.flatMap((order) => (order.$approval ? [order.id] : [])));
			const clear = lapsed.rows.filter(
				(row) => !row.$approval && !(row.order && waiting.has(row.order.id))
			);
			if (clear.length > 0)
				yield* ctx.update.order_lines(
					clear.map(({ id, revision }) => ({
						target: { id, revision },
						set: { reserved: '0' }
					}))
				);
		};
		const now = Date.parse(ctx.now);
		const book = yield* Effect.all(stockReads(ctx), { concurrency: 'unbounded' });
		// part of the stock or of the open lines would tell some people wrongly, and leave others untold
		const cut = Object.entries(book).flatMap(([model, { next }]) => (next ? [model] : []));
		if (cut.length > 0)
			return yield* Effect.die(new Error(`more rows than one read takes: ${cut.join(', ')}`));
		const stock = stockAvailability(book, { today, now });
		const { commercial_settings, sys_user, sys_team, check_alerts } = yield* Effect.all(
			{
				commercial_settings: ctx.query.commercial_settings({
					name: 'default',
					where: { code: { eq: 'default' } },
					limit: 1
				}),
				sys_user: ctx.query.sys_user({
					name: 'default',
					where: { active: { eq: true } },
					limit: 10_000
				}),
				sys_team: ctx.query.sys_team({ name: 'default', limit: 1000 }),
				check_alerts: ctx.query.check_alerts({ name: 'default', limit: 10_000 })
			},
			{ concurrency: 'unbounded' }
		);
		const settings = commercial_settings.rows[0] ?? DEFAULT_CHECKS;
		const staff = staffOf(sys_user.rows, sys_team.rows);
		const admins = sys_user.rows.flatMap(({ id, admin }) => (admin ? [id] : []));
		yield* tellAttention(ctx, book.sys_integration.rows, admins);

		const changed = flips(stock, staff, check_alerts.rows);
		const tell = function* (kind: 'changed' | 'morning', found: Findings) {
			const ids = [
				...new Set(Object.values(found).flatMap((rows) => rows.flatMap(({ order }) => order ?? [])))
			];
			const orders = yield* ctx.query.orders({
				name: 'row',
				where: { id: { in: ids } },
				limit: Math.max(1, ids.length)
			});
			const labels = yield* orderLabels(ctx, orders.rows, sys_user.rows);
			const notices = alertNotices(kind, found, labels);
			if (notices.length > 0)
				yield* ctx.notify(
					notices.map(({ user, ...notice }) => ({
						to: [{ user }],
						...notice,
						via: ['email' as const],
						// a retried run says the same once
						once: `${trigger.id}:${kind}:${user}:${Hash.string(JSON.stringify(notice))}`
					}))
				);
		};
		if (!morning) {
			yield* tell('changed', changed);
			yield* remember(ctx, changed.memory);
			if (rollover) yield* clearLapsedReservations();
			return;
		}

		const due = ordersDue(stock, today, settings.delivery_order_days);
		const { transactions: made, stock_snapshots: held } = yield* Effect.all(
			{
				transactions: ctx.query.transactions({
					name: 'row',
					where: { order: { in: due }, kind: { eq: 'delivery' }, status: { eq: 'draft' } },
					limit: 10_000
				}),
				stock_snapshots: ctx.query.stock_snapshots({
					name: 'lots',
					where: { received_on: { is_null: false } },
					limit: 10_000
				})
			},
			{ concurrency: 'unbounded' }
		);
		const owed = yield* ctx.query.account_entries(accountsRead('sales', today));
		const aged = agedEntries(owed.rows, today);
		const unpaid = against(
			'old_money',
			oldMoney({ today, limits: settings.overdue_days, entries: aged, staff }),
			check_alerts.rows
		);
		// the contracts Kingdee has audited, whose terms ask for money before the goods
		const settlements = yield* ctx.query.settlements({ name: 'default', limit: 10_000 });
		const payFirst = settlements.rows.flatMap(({ id, name }) => (moneyFirst(name) ? [id] : []));
		const signed = yield* ctx.query.orders({
			name: 'prepayment',
			as_of: 'approved',
			where: {
				direction: { eq: 'sales' },
				linked: { eq: true },
				active: { eq: true },
				unaudited: { eq: false },
				payment_terms: { in: payFirst }
			},
			limit: 10_000
		});
		if (signed.next) return yield* Effect.die(new Error('more rows than one read takes: orders'));
		const unreceived = against(
			'unprepaid',
			unprepaid({
				today,
				depositDays: settings.prepayment_days,
				aheadDays: settings.delivery_order_days,
				limits: settings.overdue_days,
				contracts: signed.rows.flatMap((order) => {
					if (!order.party || !order.payment_terms) return [];
					const open = order.lines.filter((line) => BigDecimal.isPositive(decimal(line.open_qty)));
					return [
						{
							order: order.id,
							party: order.party.id,
							related_party: order.party.related_party,
							owner: order.owner ?? null,
							currency: order.currency,
							ordered_on: order.ordered_on,
							terms: order.payment_terms.name,
							total: order.total ?? '0',
							// a line's share still to go out, of what the line comes to
							open: Decimal.text(
								BigDecimal.sumAll(
									open.map((line) =>
										BigDecimal.multiply(
											decimal(line.total),
											BigDecimal.divideUnsafe(decimal(line.open_qty), decimal(line.quantity))
										)
									)
								),
								currencyDigits(order.currency)
							),
							// a line with no batch is due on its order's date
							due:
								open
									.flatMap(
										(line) =>
											line.group?.estimated_delivery_date ?? order.estimated_delivery_date ?? []
									)
									.toSorted()[0] ?? null,
							shipped: order.lines.some((line) =>
								BigDecimal.isPositive(decimal(line.shipped_quantity))
							)
						}
					];
				}),
				paid: new Map(
					agedAccounts(aged).flatMap(({ key, in_credit }) => (in_credit ? [[key, in_credit]] : []))
				),
				staff
			}),
			check_alerts.rows
		);
		const found = everyMorning({
			today,
			shortDays: settings.remind_days,
			deliveryOrderDays: settings.delivery_order_days,
			stock,
			onDeliveryOrder: new Set(
				made.rows.flatMap(({ items }) => (items ?? []).flatMap((item) => item.order_line_id ?? []))
			),
			staff,
			admins
		});
		const known = new Set(found.short.map(({ subject }) => subject));
		yield* tell('morning', {
			...found,
			short: [...found.short, ...changed.short.filter(({ subject }) => !known.has(subject))],
			again: changed.again,
			unprepaid: unreceived.news,
			unpaid: unpaid.news
		});
		const old = against(
			'old_stock',
			oldStock({ today, limits: settings.old_stock_days, lots: held.rows, staff }),
			check_alerts.rows
		);
		const [first] = old.news;
		if (first)
			yield* ctx.notify({
				to: first.people.map((user) => ({ user })),
				title: msg('notifications.checks.old_stock_title', { count: old.news.length }),
				description: msg('notifications.checks.old_stock_body', {
					items: tableRows(
						old.news.map(({ line }) => {
							const parts = line.split(' · ');
							return parts.length >= 4
								? [parts[0] ?? '—', parts[1] ?? '—', parts[2] ?? '—', parts.slice(3).join(' · ')]
								: [parts[0] ?? '—', '—', parts[1] ?? '—', parts.slice(2).join(' · ') || '—'];
						})
					)
				}),
				link: { path: '/app/operations/warehouse/stock?tab=stock' },
				once: `${trigger.id}:old_stock`
			});
		yield* remember(ctx, [...changed.memory, unreceived, unpaid, old]);
		yield* clearLapsedReservations();
	}
});
