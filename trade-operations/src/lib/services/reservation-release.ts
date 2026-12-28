import { BigDecimal, Context, Effect, Layer } from 'effect';
import {
	PlainDate,
	type AutomationCtx,
	type BodyError,
	type Id,
	type QueryRow
} from '@norbital-ai/fuselage';
import { amount, concerned, type Staff } from '../order-notices.js';
import { datedBefore } from '../past-orders.js';
import type { Finding } from '../warnings.js';

type ReservedLine = QueryRow<'order_lines', 'schedule'>;

/** One reservation released automatically at 08:00 because no delivery order exists within threshold. */
export type ReleasedReservation = {
	readonly lineId: Id<'order_lines'>;
	readonly orderId: Id<'orders'>;
	readonly product: Id<'products'>;
	readonly productName: string;
	readonly ownerId: Id<'sys_user'> | null;
	readonly date: PlainDate;
	readonly releasedQty: string;
	readonly unit: string;
	readonly thresholdDays: number;
};

type ReservedLineInput = Pick<
	ReservedLine,
	'id' | 'revision' | 'product' | 'unit' | 'reserved' | '$approval'
> & {
	readonly group: { readonly estimated_delivery_date: PlainDate } | null;
	readonly order: {
		readonly id: Id<'orders'>;
		readonly estimated_delivery_date: PlainDate | null;
		readonly owner?: Id<'sys_user'> | null;
	} | null;
};

/**
 * Pure kernel: selects approved, non-pending sales lines with `reserved > 0` whose planned delivery date
 * is on or before `today + thresholdDays` and that have NO delivery order (`onDeliveryOrder`) yet.
 */
export function selectReservationsWithoutDo<L extends ReservedLineInput>(input: {
	readonly lines: readonly L[];
	readonly heldOrderIds: ReadonlySet<Id<'orders'>>;
	readonly onDeliveryOrder: ReadonlySet<string>;
	readonly today: PlainDate;
	readonly thresholdDays: number;
}): readonly (L & { readonly dueDate: PlainDate })[] {
	const cutoff = PlainDate.addDays(input.today, input.thresholdDays);
	return input.lines.flatMap((line) => {
		if (line.$approval || !line.order || input.heldOrderIds.has(line.order.id)) return [];
		if (!BigDecimal.isPositive(BigDecimal.fromStringUnsafe(line.reserved))) return [];
		const date = line.group?.estimated_delivery_date ?? line.order.estimated_delivery_date ?? null;
		if (date === null || date > cutoff) return [];
		if (input.onDeliveryOrder.has(line.id)) return [];
		return [{ ...line, dueDate: date }];
	});
}

/** Converts released reservations into morning-digest `Finding` rows. */
export function releasedReservationFindings(
	released: readonly ReleasedReservation[],
	staff: Staff
): readonly Finding[] {
	return released.map((entry) => ({
		subject: `res_rel:${entry.lineId}`,
		order: entry.orderId,
		line: [
			entry.date,
			entry.productName,
			`−${amount(entry.releasedQty, entry.unit)}`,
			entry.thresholdDays === 0 ? 'No DO on delivery day' : `No DO within ${entry.thresholdDays}d`
		].join(' · '),
		people: concerned(staff, entry.ownerId)
	}));
}

export type ReservationReleaseCtx = Pick<AutomationCtx, 'query' | 'update' | 'today'>;

export interface ReservationReleaseServiceShape {
	/** Clears reservations whose delivery date has already passed (midnight rollover). */
	readonly releaseLapsed: () => Effect.Effect<number, BodyError>;
	/**
	 * At 08:00, releases reservations on active sales lines due within `thresholdDays` (including overdue)
	 * that have no draft or issued delivery order in Kingdee. Returns structured findings for the morning digest.
	 */
	readonly releaseWithoutDo: (
		thresholdDays: number | null,
		staff: Staff
	) => Effect.Effect<readonly Finding[], BodyError>;
}

export class ReservationReleaseService extends Context.Service<
	ReservationReleaseService,
	ReservationReleaseServiceShape
>()('trade/ReservationReleaseService') {}

export const ReservationReleaseServiceLive = (ctx: ReservationReleaseCtx) =>
	Layer.succeed(ReservationReleaseService, {
		releaseLapsed: Effect.fnUntraced(function* () {
			const lapsed = yield* ctx.query.order_lines({
				name: 'schedule',
				as_of: 'approved',
				where: { reserved: { gt: '0' }, ...datedBefore(ctx.today) },
				limit: 10_000
			});
			if (lapsed.rows.length === 0) return 0;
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
			return clear.length;
		}),
		releaseWithoutDo: Effect.fnUntraced(function* (thresholdDays: number | null, staff: Staff) {
			if (thresholdDays === null) return [];
			const reserved = yield* ctx.query.order_lines({
				name: 'schedule',
				as_of: 'approved',
				where: {
					reserved: { gt: '0' },
					order: { is: { direction: { eq: 'sales' }, active: { eq: true } } }
				},
				limit: 10_000
			});
			if (reserved.rows.length === 0) return [];
			const orderIds = [...new Set(reserved.rows.flatMap(({ order }) => order?.id ?? []))];
			const productIds = [...new Set(reserved.rows.map(({ product }) => product))];
			const { orders, transactions, products } = yield* Effect.all(
				{
					orders:
						orderIds.length > 0
							? ctx.query.orders({
									name: 'row',
									where: { id: { in: orderIds } },
									limit: orderIds.length
								})
							: Effect.succeed({ rows: [] }),
					transactions:
						orderIds.length > 0
							? ctx.query.transactions({
									name: 'row',
									where: {
										order: { in: orderIds },
										kind: { eq: 'delivery' },
										status: { eq: 'draft' }
									},
									limit: 10_000
								})
							: Effect.succeed({ rows: [] }),
					products:
						productIds.length > 0
							? ctx.query.products({
									name: 'row',
									where: { id: { in: productIds } },
									limit: productIds.length
								})
							: Effect.succeed({ rows: [] })
				},
				{ concurrency: 'unbounded' }
			);
			const heldOrderIds = new Set(
				orders.rows.flatMap((order) => (order.$approval ? [order.id] : []))
			);
			const onDeliveryOrder = new Set(
				transactions.rows.flatMap(({ items }) =>
					(items ?? []).flatMap((item) => item.order_line_id ?? [])
				)
			);
			const productNames = new Map(products.rows.map(({ id, name }) => [id, name]));
			const toRelease = selectReservationsWithoutDo({
				lines: reserved.rows,
				heldOrderIds,
				onDeliveryOrder,
				today: ctx.today,
				thresholdDays
			});
			if (toRelease.length === 0) return [];
			yield* ctx.update.order_lines(
				toRelease.map(({ id, revision }) => ({
					target: { id, revision },
					set: { reserved: '0' }
				}))
			);
			return releasedReservationFindings(
				toRelease.flatMap((row) =>
					row.order
						? [
								{
									lineId: row.id,
									orderId: row.order.id,
									product: row.product,
									productName: productNames.get(row.product) ?? row.product,
									ownerId: row.order.owner ?? null,
									date: row.dueDate,
									releasedQty: row.reserved,
									unit: row.unit,
									thresholdDays
								}
							]
						: []
				),
				staff
			);
		})
	});

/** Runs a `ReservationReleaseService` program against an automation context. */
export const withReservationRelease = <A, E>(
	ctx: ReservationReleaseCtx,
	program: Effect.Effect<A, E, ReservationReleaseService>
) => Effect.provide(program, ReservationReleaseServiceLive(ctx));
