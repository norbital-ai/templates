import { deliveryMoves } from './delivery-state.js';
import type { Id, Row } from '@norbital-ai/fuselage';
import type { PageContext } from '@norbital-ai/fuselage/page';
import { format } from '@norbital-ai/ui';
import { BigDecimal, Effect } from 'effect';
import type { Reason } from './delivery-risks.js';
import type { Answer, Delivery, Flag, OpenLine } from './projection.js';
import {
	daysAheadRead,
	logisticsStockAvailabilityRead,
	othersRead,
	stockAvailabilityRead
} from './stock-availability.js';
import { pastLinesRead, pastOthersRead } from './past-orders.js';
import { formatQty, toBaseQty } from './quantities.js';
import { displayUnit, qtyToDisplay } from './unit-display.js';

/**
 * The stock read a page may make: each role reads stock through its own output, and every open line in sums
 * (`othersRead`), so the lines of orders it may not read count without being named, and the days recorded ahead. All
 * together, once all are read, and only whole: a read cut at its limit holds part of the stock or of the open lines, so
 * no figure comes of it and every page that asks is told why.
 */
export const stockReadFor = (ctx: PageContext) => {
	const read =
		ctx.catalog?.stock_snapshots?.output === 'logistics'
			? ctx.query(logisticsStockAvailabilityRead)
			: ctx.query(stockAvailabilityRead);
	const sums = ctx.query(othersRead);
	const ahead = ctx.query(daysAheadRead(ctx.clock('day').today));
	const all = () => {
		const answer = read.current;
		const others = sums.current?.order_lines;
		const days = ahead.current;
		if (!answer || !others || !days) return undefined;
		const book = { ...answer, ...days };
		return { answer: book, others, cut: [...Object.values(book), others].some(({ next }) => next) };
	};
	return {
		get current() {
			const found = all();
			return found && !found.cut ? { answer: found.answer, others: found.others } : undefined;
		},
		get error(): { readonly message: string } | undefined {
			return (
				read.error ??
				sums.error ??
				ahead.error ??
				(all()?.cut ? { message: ctx.t('stock.availability.incomplete') } : undefined)
			);
		}
	};
};

/** The lines planned on past days, as far as the reader may open their orders. */
export const pastLinesFor = (ctx: PageContext, ...asked: Parameters<typeof pastLinesRead>) => {
	const read = pastLinesRead(...asked);
	return ctx.catalog?.order_lines?.output === 'logistics'
		? ctx.query({ order_lines: { ...read, output: 'logistics' } })
		: ctx.query({ order_lines: read });
};
/** Every line planned on those days in sums, which counts the lines of orders the reader may not open. */
export const pastOthersFor = (ctx: PageContext, ...asked: Parameters<typeof pastOthersRead>) =>
	ctx.query(pastOthersRead(...asked));

/** Who a line is in words: its order and batch, or the orders of others it stands for, by how many lines. */
export const lineName = (ctx: Pick<PageContext, 't'>, line: OpenLine) =>
	line.kind === 'order'
		? [line.orderNumber, line.batchLabel].filter(Boolean).join(' ')
		: othersName(ctx, line.direction, line.lines);
/** Lines of orders the reader may not read, in words: whose, and how many orders. */
export const othersName = (
	ctx: Pick<PageContext, 't'>,
	direction: 'sales' | 'purchasing',
	lines: number
) =>
	ctx.t('cover.others.name', {
		who: ctx.t(direction === 'sales' ? 'cover.others.sales' : 'cover.others.purchases'),
		orders: lines === 1 ? ctx.t('plan.board.order') : ctx.t('plan.board.orders', { count: lines })
	});

/**
 * What each order comes to in all, of every product on it: for those the reader may read with their prices. An order
 * of others stays a number.
 */
export const orderTotalsFor = (ctx: PageContext, ids: readonly Id<'orders'>[]) => {
	const readable = ctx.catalog?.orders;
	return ids.length > 0 && readable && readable.output === undefined
		? ctx.query({
				orders: {
					where: { id: { in: ids.slice(0, 500) } },
					fields: ['total', 'currency', 'line_count'],
					limit: 500
				}
			})
		: null;
};
export const orderInAll = (
	ctx: Pick<PageContext, 't' | 'locale'>,
	order: Pick<Row<'orders'>, 'total' | 'currency' | 'line_count'> | undefined
) => ({
	order_total:
		order && order.total !== null
			? format({ kind: 'money' }, order.total, { locale: ctx.locale, currency: order.currency })
			: null,
	// one item is the one the row is about
	order_items:
		order && (order.line_count ?? 0) > 1
			? ctx.t('plan.day.items', { count: order.line_count ?? 0 })
			: null
});

/** A quantity in the stock's unit, as a screen shows it; its unit is named beside it. */
export const shownQty = (value: BigDecimal.BigDecimal | null, unit: string | null) => {
	if (value === null) return null;
	const text = formatQty(value);
	return qtyToDisplay(text, unit) ?? text;
};
/** The same quantity as text people read. */
export const shownText = (
	ctx: Pick<PageContext, 'locale'>,
	value: BigDecimal.BigDecimal | null,
	unit: string | null
) => {
	const shown = shownQty(value, unit);
	return shown === null
		? null
		: format({ kind: 'decimal', scale: 3 }, shown, { locale: ctx.locale });
};
/** A change with its sign: −2, +5, or 0. */
export const signedText = (
	ctx: Pick<PageContext, 'locale'>,
	value: BigDecimal.BigDecimal | null,
	unit: string | null
) => {
	if (value === null) return null;
	const text = shownText(ctx, BigDecimal.abs(value), unit);
	const sign = BigDecimal.isNegative(value) ? '−' : BigDecimal.isPositive(value) ? '+' : '';
	return text === null ? null : `${sign}${text}`;
};
export const shownUnit = (ctx: Pick<PageContext, 'locale'>, unit: string | null) =>
	displayUnit(unit, ctx.locale) || unit || '';

/** An answer in words, for a table cell, an export and a card alike. */
export const answerText = (
	ctx: Pick<PageContext, 't' | 'locale'>,
	answer: Answer,
	unit: string | null
) => {
	if (answer.kind === 'reserved') return ctx.t('cover.answer.reserved');
	if (answer.kind === 'unknown') return ctx.t('cover.answer.unknown');
	if (answer.kind === 'ok')
		return answer.on === 'stock'
			? ctx.t('cover.answer.ok_stock')
			: answer.purchase === null
				? ctx.t('cover.answer.ok_purchase_due', {
						due: format({ kind: 'date' }, answer.due, { locale: ctx.locale })
					})
				: ctx.t('cover.answer.ok_purchase', { purchase: answer.purchase });
	const by = `${shownText(ctx, answer.by, unit) ?? ''} ${shownUnit(ctx, unit)}`;
	return answer.until
		? ctx.t('cover.answer.short_until', {
				by,
				until: format({ kind: 'date' }, answer.until, { locale: ctx.locale })
			})
		: ctx.t('cover.answer.short', { by });
};
export const answerTone = (answer: Answer) =>
	answer.kind === 'short'
		? ('destructive' as const)
		: answer.kind === 'reserved'
			? ('info' as const)
			: answer.kind === 'unknown'
				? ('outline' as const)
				: ('success' as const);
export const flagText = (
	ctx: Pick<PageContext, 't'>,
	flag: Flag | Extract<Reason, { readonly kind: 'details' }>['missing']
) => ctx.t(`cover.flag.${flag}`);

/**
 * Changes what is reserved for some lines in one write: a Reserve or a Release names one, a Give two. Each line is read
 * again first, so the write names its latest revision and adds to what is reserved now.
 */
export const reserve = (
	ctx: PageContext,
	/** The change for each line, in the stock's unit; below zero lets go. */
	changes: readonly { readonly line: Id<'order_lines'>; readonly by: BigDecimal.BigDecimal }[],
	unit: string | null
) =>
	Effect.gen(function* () {
		const { order_lines } = yield* ctx.query({
			order_lines: {
				output: 'schedule',
				where: { id: { in: changes.map(({ line }) => line) } },
				fields: ['revision', 'reserved', 'unit'],
				limit: changes.length
			}
		});
		return yield* ctx.act({
			'order_lines.update': order_lines.rows.flatMap((row) => {
				const change = changes.find(({ line }) => line === row.id);
				const by = change && toBaseQty(change.by, unit, row.unit);
				if (!by) return [];
				const next = BigDecimal.sum(BigDecimal.fromStringUnsafe(row.reserved), by);
				return [
					{
						target: { id: row.id, revision: row.revision },
						set: {
							reserved: formatQty(BigDecimal.isNegative(next) ? BigDecimal.fromBigInt(0n) : next)
						}
					}
				];
			})
		});
	});

/**
 * Whether goods of a region can still be reserved for a delivery: it ships from there, wants more, and no approval
 * holds it, since nothing of it changes until that is decided.
 */
export const wantsFrom = (delivery: Delivery, regionKey: string | null) =>
	regionKey !== null &&
	delivery.line.kind === 'order' &&
	delivery.line.orderId !== null &&
	delivery.line.regionKey === regionKey &&
	deliveryMoves[delivery.state].includes('reserve') &&
	BigDecimal.isPositive(delivery.rest);
/** The look of the row whose actions stand at the foot of the sheet, in a table and on a phone's card. */
export const PICKED_ROW =
	'bg-brand/10 [--row-bg:color-mix(in_oklab,var(--color-brand)_14%,var(--color-card))]!';
export type ReservationKind = 'reserve' | 'release' | 'give' | 'ask';
/** A delivery of the reader's own. */
export const isOwn = ({ line }: Pick<Delivery, 'line'>, actorId: string | null) =>
	actorId !== null && line.kind === 'order' && line.ownerId === actorId;
/**
 * What a member may start from a delivery: on their own, Reserve, Release and Give; on goods another has reserved, Ask,
 * where a delivery of their own wants them. Ask goes to whoever has reserved goods of the product in that region, so it
 * stands as well on the lines of orders the reader may not read.
 */
export const reservationActions = (
	delivery: Delivery,
	actorId: string | null,
	deliveries: readonly Delivery[]
) => {
	const { line } = delivery;
	if (actorId === null || (line.kind === 'order' && line.orderId === null)) return [];
	if (!isOwn(delivery, actorId))
		return BigDecimal.isPositive(delivery.reserved) &&
			deliveries.some((own) => isOwn(own, actorId) && wantsFrom(own, line.regionKey))
			? (['ask'] as const)
			: [];
	const { regionKey } = line;
	return [
		...(wantsFrom(delivery, regionKey) ? (['reserve'] as const) : []),
		...(['release', 'give'] as const).filter((move) => deliveryMoves[delivery.state].includes(move))
	];
};
