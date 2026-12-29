import { Decimal, automation, msg } from '@norbital-ai/fuselage';
import { BigDecimal, Effect, Hash } from 'effect';
import { moneyFirst } from '../service/period/+service.js';
import { staffOf, tableRows } from '../service/order_notices/+service.js';
import { orderLabels } from '../service/order_notices/io.js';
import { currencyDigits } from '../service/quantities/+service.js';
import { accountsRead, agedAccounts, agedEntries } from '../service/accounts/+service.js';
const decimal = (value: string | null | undefined) =>
	value ? BigDecimal.fromStringUnsafe(value) : BigDecimal.fromBigInt(0n);
import { unfulfilledWithDownstreamImpact } from '../service/fulfillment_warnings/+service.js';
import { ReservationReleaseService, withReservationRelease } from '../service/reservation/io.js';
import { stockAvailability } from '../service/stock_availability/+service.js';
import { stockReads } from '../service/stock_availability/io.js';
import {
	against,
	alertNotices,
	everyMorning,
	flips,
	oldMoney,
	oldStock,
	ordersDue,
	unprepaid,
	type Findings
} from '../service/warnings/+service.js';
import { remember, tellAttention } from '../service/warnings/io.js';
import { DEFAULT_CHECKS } from '../service/period/+service.js';

/**
 * The workspace's single scheduled cron (`0 8 * * *`) + real-time projection monitor:
 * - On stock/order changes or midnight `time` rollovers: re-evaluates projection flips (shortage / recovery) and clears
 *   lapsed reservations whose delivery date has passed.
 * - Every morning at 08:00 (or manual Run now):
 *   1. Releases reservations on sales lines within `reservation_release_days` that still have no DO (`ReservationReleaseService`).
 *   2. Evaluates daily unfulfilled SO & PO warnings with downstream trajectory impact (`unfulfilledWithDownstreamImpact`).
 *   3. Sends each person one role-scoped HTML digest covering released reservations, unfulfilled SOs/POs + downstream
 *      impact, shortages, missing DOs, overdue orders, old stock, and overdue deposits/invoices.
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

		// At 08:00, release reservations that still have no DO within threshold BEFORE reading stock so
		// the morning projection and downstream impact reflect the newly freed stock.
		const releasedReservations = morning
			? yield* withReservationRelease(
					ctx,
					Effect.gen(function* () {
						const releaser = yield* ReservationReleaseService;
						yield* releaser.releaseLapsed();
						return yield* releaser.releaseWithoutDo(
							settings.reservation_release_days ?? null,
							staff
						);
					})
				)
			: [];

		const now = Date.parse(ctx.now);
		const book = yield* Effect.all(stockReads(ctx), { concurrency: 'unbounded' });
		const cut = Object.entries(book).flatMap(([model, { next }]) => (next ? [model] : []));
		if (cut.length > 0)
			return yield* Effect.die(new Error(`more rows than one read takes: ${cut.join(', ')}`));
		const stock = stockAvailability(book, { today, now });
		yield* tellAttention(ctx, book.sys_integration.rows, admins);

		const changed = flips(stock, staff, check_alerts.rows);
		const tell = function* (kind: 'changed' | 'morning', found: Findings) {
			const ids = [
				...new Set(Object.values(found).flatMap((rows) => rows.flatMap(({ order }) => order ?? [])))
			];
			const orders =
				ids.length > 0
					? yield* ctx.query.orders({
							name: 'row',
							where: { id: { in: ids } },
							limit: ids.length
						})
					: { rows: [] };
			const labels = yield* orderLabels(ctx, orders.rows, sys_user.rows);
			const notices = alertNotices(kind, found, labels);
			if (notices.length > 0)
				yield* ctx.notify(
					notices.map(({ user, ...notice }) => ({
						to: [{ user }],
						...notice,
						via: ['email' as const],
						once: `${trigger.id}:${kind}:${user}:${Hash.string(JSON.stringify(notice))}`
					}))
				);
		};

		if (!morning) {
			yield* tell('changed', changed);
			yield* remember(ctx, changed.memory);
			if (rollover) {
				yield* withReservationRelease(
					ctx,
					Effect.gen(function* () {
						const releaser = yield* ReservationReleaseService;
						yield* releaser.releaseLapsed();
					})
				);
			}
			return;
		}

		const doWindow = Math.max(settings.delivery_order_days, settings.unfulfilled_so_days);
		const due = ordersDue(stock, today, doWindow);
		const { transactions: made, stock_snapshots: held } = yield* Effect.all(
			{
				transactions:
					due.length > 0
						? ctx.query.transactions({
								name: 'row',
								where: { order: { in: due }, kind: { eq: 'delivery' }, status: { eq: 'draft' } },
								limit: 10_000
							})
						: Effect.succeed({ rows: [] }),
				stock_snapshots: ctx.query.stock_snapshots({
					name: 'lots',
					where: { received_on: { is_null: false } },
					limit: 10_000
				})
			},
			{ concurrency: 'unbounded' }
		);
		const onDeliveryOrder = new Set(
			made.rows.flatMap(({ items }) => (items ?? []).flatMap((item) => item.order_line_id ?? []))
		);
		const owed = yield* ctx.query.account_entries(accountsRead('sales', today));
		const aged = agedEntries(owed.rows, today);
		const unpaid = against(
			'old_money',
			oldMoney({ today, limits: settings.overdue_days, entries: aged, staff }),
			check_alerts.rows
		);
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
			onDeliveryOrder,
			staff,
			admins
		});
		const fulfillment = unfulfilledWithDownstreamImpact({
			today,
			products: stock.products,
			unfulfilledSoDays: settings.unfulfilled_so_days,
			unfulfilledPoDays: settings.unfulfilled_po_days,
			onDeliveryOrder,
			staff
		});
		const known = new Set(found.short.map(({ subject }) => subject));
		yield* tell('morning', {
			...found,
			reservations_released: releasedReservations,
			unfulfilled_so: fulfillment.unfulfilled_so,
			unfulfilled_po: fulfillment.unfulfilled_po,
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
	}
});
