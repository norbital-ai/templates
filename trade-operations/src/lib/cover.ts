import { PlainDate, type Id, type Row } from '@norbital-ai/fuselage';
import type { PageContext, PageContextFor } from '@norbital-ai/fuselage/page';
import { format } from '@norbital-ai/ui';
import { DateTime, Duration, Effect, Option } from 'effect';
import {
	DECIMAL_ZERO,
	absDecimal,
	addDecimal,
	cmpDecimal,
	parseDecimalUnsafe,
	type ScaledDecimal
} from '@norbital-ai/fuselage/pure';
import type { Reason } from '../service/projection/+service.js';
import type { Answer, Flag, OpenLine } from '../service/projection/+service.js';
import {
	daysAheadRead,
	ledgersRead,
	openLinesRead,
	othersRead
} from '../service/stock_availability/+service.js';
import { pastLinesRead, pastOthersRead } from '../service/past_orders/+service.js';
import { formatQty, toBaseQty } from '../service/quantities/+service.js';
import type { Read } from '../service/reads/io.js';
import { displayUnit, qtyToDisplay } from '../service/quantities/+service.js';

export {
	isOwn,
	reservableQty,
	reservationActions,
	reservationExpiry,
	wantsFrom,
	type ReservationExpiry,
	type ReservationKind
} from '../service/reservation/+service.js';
import type { ReservationExpiry } from '../service/reservation/+service.js';

export type StockViewerCtx = PageContext<
	| 'manager'
	| 'finance'
	| 'sales'
	| 'sales_all_orders'
	| 'procurement'
	| 'procurement_all_orders'
	| 'logistics'
	| '$approval'
>;

export type ReserveCtx = PageContextFor<{
	query: { order_lines: 'schedule' };
	update: { order_lines: ['reserved'] };
}>;

/**
 * The stock read a page may make, with every open line in sums (`othersRead`), so the lines of orders it may not read
 * count without being named, and the days recorded ahead. All
 * together, once all are read, and only whole: a read cut at its limit holds part of the stock or of the open lines, so
 * no figure comes of it and every page that asks is told why.
 */
export const stockReadFor = (ctx: StockViewerCtx, products?: readonly Id<'products'>[]) => {
	const fullCommitments = ctx.for(
		'manager',
		'finance',
		'procurement',
		'procurement_all_orders',
		'logistics',
		'$approval'
	);
	const baseReads = {
		sys_integration: ctx.query.sys_integration(ledgersRead),
		products: ctx.query.products({
			name: 'stock',
			...(products ? { where: { id: { in: products } } } : {}),
			limit: 10_000
		}),
		commercial_settings: ctx.query.commercial_settings({
			name: 'logistics',
			where: { code: { eq: 'default' } },
			limit: 1
		}),
		warehouses: ctx.query.warehouses({ name: 'row', limit: 10_000 }),
		stock_snapshots: ctx.query.stock_snapshots({
			name: 'row',
			...(products ? { where: { product: { in: products } } } : {}),
			aggregate: { by: ['source', 'product', 'warehouse', 'unit'], sum: ['on_hand'] },
			limit: 10_000
		}),
		order_lines: ctx.query.order_lines({
			...openLinesRead,
			where: { ...openLinesRead.where, ...(products ? { product: { in: products } } : {}) },
			as_of: 'approved'
		})
	};
	const fullCommitmentsRead =
		fullCommitments !== null
			? fullCommitments.query.source_stock_commitments({ name: 'default', limit: 1000 })
			: null;
	const summaryCommitmentsRead =
		fullCommitments === null
			? ctx.query.source_stock_commitments({ name: 'summary', limit: 1000 })
			: null;
	const historyRead = ctx.query.stock_balance_history(
		daysAheadRead(ctx.clock('day').today, products)
	);
	const sums = ctx.query.order_lines({
		...othersRead,
		where: { ...othersRead.where, ...(products ? { product: { in: products } } : {}) }
	});
	const all = () =>
		Option.getOrUndefined(
			Option.all({
				answer: Option.all({
					sys_integration: answered(baseReads.sys_integration),
					products: answered(baseReads.products),
					commercial_settings: answered(baseReads.commercial_settings),
					warehouses: answered(baseReads.warehouses),
					stock_snapshots: answered(baseReads.stock_snapshots),
					order_lines: answered(baseReads.order_lines),
					source_stock_commitments:
						fullCommitmentsRead !== null
							? answered(fullCommitmentsRead)
							: summaryCommitmentsRead !== null
								? answered(summaryCommitmentsRead)
								: Option.none(),
					stock_balance_history: answered(historyRead)
				}),
				others: answered(sums)
			})
		);
	const cut = ({ answer, others }: NonNullable<ReturnType<typeof all>>) =>
		[...Object.values(answer), others].some(({ next }) => next);
	return {
		get current() {
			const found = all();
			return found && !cut(found) ? found : undefined;
		},
		get error(): { readonly message: string } | undefined {
			const failed = [
				...Object.values(baseReads),
				...(fullCommitmentsRead ? [fullCommitmentsRead] : []),
				...(summaryCommitmentsRead ? [summaryCommitmentsRead] : []),
				historyRead,
				sums
			].find(({ error }) => error);
			if (failed) return failed.error;
			const found = all();
			return found && cut(found) ? { message: ctx.t('stock.availability.incomplete') } : undefined;
		}
	};
};
const answered = <A>(read: Read<A, unknown>) => Option.fromUndefinedOr(read.current);

/** The lines planned on past days, as far as the reader may open their orders. */
export const pastLinesFor = (ctx: StockViewerCtx, ...asked: Parameters<typeof pastLinesRead>) =>
	ctx.query.order_lines(pastLinesRead(...asked));
/** Every line planned on those days in sums, which counts the lines of orders the reader may not open. */
export const pastOthersFor = (ctx: StockViewerCtx, ...asked: Parameters<typeof pastOthersRead>) =>
	ctx.query.order_lines(pastOthersRead(...asked));

const ONE_READ = Duration.minutes(10);

/** Last calendar day guaranteed complete in `zone` given a feed observation timestamp. */
export const knownThrough = (read_at: string | null, zone: string | undefined): PlainDate | null =>
	read_at === null
		? null
		: DateTime.make(read_at).pipe(
				Option.map(DateTime.subtractDuration(ONE_READ)),
				Option.flatMap((began) => DateTime.makeZoned(began, { timeZone: zone ?? 'UTC' })),
				Option.map((began) =>
					PlainDate.addDays(PlainDate.unsafe(DateTime.formatIsoDate(began)), -1)
				),
				Option.getOrNull
			);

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
	const totalsCtx = ctx.with({ query: { orders: 'in_all' } });
	return ids.length > 0 && totalsCtx !== null
		? totalsCtx.query.orders({
				name: 'in_all',
				where: { id: { in: ids.slice(0, 500) } },
				limit: 500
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
export const shownQty = (value: ScaledDecimal | null, unit: string | null) => {
	if (value === null) return null;
	const text = formatQty(value);
	return qtyToDisplay(text, unit) ?? text;
};
/** The same quantity as text people read. */
export const shownText = (
	ctx: Pick<PageContext, 'locale'>,
	value: ScaledDecimal | null,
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
	value: ScaledDecimal | null,
	unit: string | null
) => {
	if (value === null) return null;
	const text = shownText(ctx, absDecimal(value), unit);
	const cmp = cmpDecimal(value, DECIMAL_ZERO);
	const sign = cmp < 0 ? '−' : cmp > 0 ? '+' : '';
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
	ctx: ReserveCtx,
	/** The change for each line, in the stock's unit; below zero lets go. */
	changes: readonly { readonly line: Id<'order_lines'>; readonly by: ScaledDecimal }[],
	unit: string | null
) =>
	Effect.gen(function* () {
		const order_lines = yield* ctx.query.order_lines({
			name: 'schedule',
			where: { id: { in: changes.map(({ line }) => line) } },
			limit: changes.length
		});
		return yield* ctx.update.order_lines(
			order_lines.rows.flatMap((row) => {
				const change = changes.find(({ line }) => line === row.id);
				const by = change && toBaseQty(change.by, unit, row.unit);
				if (!by) return [];
				const next = addDecimal(parseDecimalUnsafe(row.reserved), by);
				return [
					{
						target: { id: row.id, revision: row.revision },
						set: {
							reserved: formatQty(cmpDecimal(next, DECIMAL_ZERO) < 0 ? DECIMAL_ZERO : next)
						}
					}
				];
			})
		);
	});

/** Formats a verified reservation expiry schedule into a compact badge label, tooltip detail, and tone. */
export const expiryDisplay = (
	ctx: Pick<PageContext, 't' | 'locale'>,
	expiry: ReservationExpiry
): {
	readonly text: string;
	readonly detail: string;
	readonly tone: 'outline' | 'warning' | 'destructive';
} => {
	const fmt = (date: PlainDate) => format({ kind: 'date' }, date, { locale: ctx.locale });
	switch (expiry.kind) {
		case 'undated':
			return { text: '—', detail: ctx.t('stock.expiry.undated'), tone: 'outline' };
		case 'lapsed':
			return {
				text: ctx.t('stock.expiry.lapsed'),
				detail: ctx.t('stock.expiry.lapsed_detail', { date: fmt(expiry.dueDate) }),
				tone: 'destructive'
			};
		case 'at_risk_no_do':
			return {
				text: ctx.t('stock.expiry.next_morning'),
				detail: ctx.t('stock.expiry.no_do_detail', { date: fmt(expiry.releaseDate) }),
				tone: 'destructive'
			};
		case 'no_do_cutoff': {
			const date = fmt(expiry.releaseDate);
			return {
				text: ctx.t('stock.expiry.cutoff', { date }),
				detail: ctx.t('stock.expiry.no_do_detail', { date }),
				tone: expiry.daysLeft <= 2 ? 'warning' : 'outline'
			};
		}
		case 'midnight_after_due': {
			const date = fmt(expiry.releaseDate);
			return {
				text: ctx.t('stock.expiry.midnight', { date }),
				detail: ctx.t('stock.expiry.midnight_detail', { date }),
				tone: expiry.daysLeft <= 2 ? 'warning' : 'outline'
			};
		}
	}
};

/** The look of the row whose actions stand at the foot of the sheet, in a table and on a phone's card. */
export const PICKED_ROW =
	'bg-brand/10 [--row-bg:color-mix(in_oklab,var(--color-brand)_14%,var(--color-card))]!';
