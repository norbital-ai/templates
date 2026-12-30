// What one order does to the others, live and in words: `orderImpactOf` over what is approved and the order as it
// stands now, whichever of the two changes. It is only ever read: nothing of it is stored.
// Regular users see informative verdicts and strictly anonymized downstream counts (never leaking colleagues' orders);
// approving managers and admins see full per-order detail including affected order links, owners, warehouses, and
// reduced-cushion deliveries.
import type { Id } from '@norbital-ai/fuselage';
import type { PageContext } from '@norbital-ai/fuselage/page';
import {
	answerText,
	answerTone,
	lineName,
	othersName,
	shownQty,
	shownText,
	shownUnit,
	stockReadFor,
	type StockViewerCtx
} from './cover.js';
import {
	orderImpactOf,
	summarizeOrderImpact,
	type OrderImpactSummary,
	type OrderNow
} from '../service/order_impact/+service.js';
import type { Delivery, Uncounted } from '../service/projection/+service.js';
import { openLinesRead } from '../service/stock_availability/+service.js';

type ImpactRowBase = {
	readonly $id: string;
	readonly part: 'own' | 'short' | 'covered' | 'less';
	readonly name: string;
	readonly product: string;
	readonly warehouse: string;
	readonly date: Delivery['line']['date'];
	readonly quantity: string | null;
	readonly unit: string;
	/** What is left after it, and what its answer and what was left were without this order. */
	readonly left: string | null;
	readonly was: string | null;
	readonly answer: string;
	/** The delivery is short. */
	readonly short: boolean;
	readonly tone: ReturnType<typeof answerTone>;
};

export type ManagerImpactRow = ImpactRowBase & {
	/** Clickable target order id for managers/admins inspecting downstream impact (`null` for own or anonymized rows). */
	readonly orderId: Id<'orders'> | null;
	readonly owner: string | null;
};

export type AnonymizedImpactRow = ImpactRowBase;

export type OrderImpactState =
	| { readonly kind: 'idle' }
	| { readonly kind: 'incomplete' }
	| { readonly kind: 'loading' }
	| { readonly kind: 'error'; readonly message: string }
	| {
			readonly kind: 'ready';
			readonly detail: 'manager';
			readonly ctx: PageContext<'manager'>;
			readonly rows: readonly ManagerImpactRow[];
			readonly summary: OrderImpactSummary;
	  }
	| {
			readonly kind: 'ready';
			readonly detail: 'anonymized';
			readonly rows: readonly AnonymizedImpactRow[];
			readonly summary: OrderImpactSummary;
	  };

/** `now` is `null` where there is nothing to work out (a reader of no stock, an order nobody is changing): then nothing is read. */
export function orderImpact(ctx: StockViewerCtx, now: () => OrderNow | null) {
	const clock = ctx.clock('minute');
	const day = ctx.clock('day');
	const order = $derived(now());
	// Managers and administrators approving or reviewing orders see full downstream order detail (clickable orders,
	// owners, and reduced-cushion rows). Non-managers never see colleagues' order identifiers or owners.
	const managerCtx = $derived(ctx.for('manager'));
	const fullDetail = $derived(managerCtx !== null);
	// everyone's figures are the approved ones: whoever reads the order sees them with what it asks for
	const id = $derived(order?.order ?? null);
	const own = $derived(
		id === null
			? null
			: ctx.query.order_lines({
					...openLinesRead,
					where: {
						...openLinesRead.where,
						order: { is: { ...openLinesRead.where.order.is, id: { eq: id } } }
					}
				})
	);
	const impactProducts = $derived.by((): readonly Id<'products'>[] | null => {
		if (order === null) return null;
		if (own !== null && own.current === undefined) return null;
		const ids = new Set<Id<'products'>>();
		for (const line of order.written?.lines ?? []) ids.add(line.product);
		for (const line of own?.current?.rows ?? []) ids.add(line.product);
		return [...ids].toSorted();
	});
	const read = $derived(
		impactProducts !== null && impactProducts.length > 0 ? stockReadFor(ctx, impactProducts) : null
	);
	// the read is live: it changes when an order, a reservation or Kingdee's stock does. Whatever changed, and however
	// much of it, one frame works it out once.
	const found = $derived(
		order && read?.current && (own === null || own.current)
			? orderImpactOf(read.current.answer, order, {
					today: day.today,
					now: Date.parse(clock.now),
					others: read.current.others.rows,
					stored: own?.current?.rows
				})
			: null
	);
	const summary = $derived<OrderImpactSummary | null>(
		found
			? summarizeOrderImpact(found.affected, found.uncounted, { includeLess: fullDetail })
			: null
	);
	const rowBaseOf = (
		item: OrderImpactSummary['actionable'][number],
		anonymize: boolean
	): ImpactRowBase => {
		const { part, product, delivery, was } = item;
		const { unit } = product.parts;
		const { line } = delivery;
		const warehouse =
			product.regions.find((region) => region.region_key === line.regionKey)?.region ??
			ctx.t('stock.availability.no_region');
		return {
			$id: `${part}:${line.lineId}`,
			part,
			// non-managers never see colleagues' order numbers even if a read policy exposes extra rows
			name:
				part === 'own' && line.kind === 'order'
					? [ctx.t('cover.impact.own'), line.batchLabel].filter(Boolean).join(' ')
					: anonymize
						? othersName(ctx, line.direction, line.kind === 'others' ? line.lines : 1)
						: lineName(ctx, line),
			product: product.product,
			warehouse,
			date: line.date,
			quantity: shownQty(delivery.open, unit),
			unit: shownUnit(ctx, unit),
			left: shownQty(delivery.left, unit),
			was:
				was === null
					? null
					: was.answer.kind === 'short'
						? answerText(ctx, was.answer, unit) // it says how much already
						: ctx.t('cover.impact.was_left', {
								answer: answerText(ctx, was.answer, unit),
								left: shownText(ctx, was.left, unit) ?? '—',
								unit: shownUnit(ctx, unit)
							}),
			answer: answerText(ctx, delivery.answer, unit),
			short: delivery.answer.kind === 'short',
			tone: answerTone(delivery.answer)
		};
	};
	const failure = $derived((read?.error ?? own?.error)?.message ?? null);
	const state = $derived.by((): OrderImpactState => {
		if (order === null) return { kind: 'idle' };
		if (failure !== null) return { kind: 'error', message: failure };
		if (impactProducts === null) return { kind: 'loading' };
		if (impactProducts.length === 0) return { kind: 'incomplete' };
		if (summary === null) return { kind: 'loading' };
		if (managerCtx !== null) {
			const rows: readonly ManagerImpactRow[] = summary.actionable.map((item) => {
				const { part, delivery } = item;
				const { line } = delivery;
				return {
					...rowBaseOf(item, false),
					orderId: part !== 'own' && line.kind === 'order' ? line.orderId : null,
					owner: line.kind === 'order' ? line.ownerName : null
				};
			});
			return { kind: 'ready', detail: 'manager', ctx: managerCtx, rows, summary };
		}
		const rows: readonly AnonymizedImpactRow[] = summary.actionable.map((item) =>
			rowBaseOf(item, item.part !== 'own')
		);
		return { kind: 'ready', detail: 'anonymized', rows, summary };
	});
	/** The outcome in one line, said in the heading: this order's own answer, then the others'. */
	const outcome = $derived.by(() => {
		const count = summary?.downstreamShortCount ?? 0;
		const covered = summary?.downstreamCoveredCount ?? 0;
		const less = fullDetail ? (summary?.downstreamLessCount ?? 0) : 0;
		const ownShort =
			state.kind === 'ready' && state.rows.some(({ part, short }) => part === 'own' && short);
		return [
			...(found?.uncounted.has('passed') ? [ctx.t('cover.impact.own_passed')] : []),
			...(found?.uncounted.has('no_date') ? [ctx.t('cover.impact.own_undated')] : []),
			...(ownShort ? [ctx.t('cover.impact.own_short')] : []),
			...(covered > 0 ? [ctx.t('cover.impact.covers', { count: covered })] : []),
			count > 0 ? ctx.t('cover.impact.makes_short', { count }) : ctx.t('cover.impact.nobody'),
			...(less > 0 ? [ctx.t('cover.impact.less_cushion', { count: less })] : [])
		].join(' · ');
	});
	return {
		get state() {
			return state;
		},
		get rows() {
			return state.kind === 'ready' ? state.rows : null;
		},
		get summary() {
			return state.kind === 'ready' ? state.summary : null;
		},
		/** True for managers and admins who see full downstream order detail, owners, and reduced-cushion rows. */
		get fullDetail() {
			return fullDetail;
		},
		/** Read as it was sent for approval, not as a form is writing it. */
		get saved() {
			return order !== null && order.order !== null && order.written === null;
		},
		/** A purchase whose form names goods: with nothing to list, no delivery is waiting for them. */
		get buys() {
			return order?.direction === 'purchasing' && (order.written?.lines.length ?? 0) > 0;
		},
		/** Why deliveries of its own are not counted: dated before today, or with no date. */
		get uncounted(): ReadonlySet<Uncounted['why']> {
			return found?.uncounted ?? new Set();
		},
		get outcome() {
			return outcome;
		},
		/** What the comparison is, in a sentence or two: a purchase is told what it does once it is in Kingdee. */
		get basis() {
			return ctx.t(
				order?.direction === 'purchasing' ? 'cover.impact.live_purchase' : 'cover.impact.live'
			);
		},
		/** How many deliveries are short, this order's own and those it makes so: the tab's counter. */
		get short() {
			return state.kind === 'ready'
				? state.rows.filter((row) => row.short && row.part !== 'covered').length
				: 0;
		},
		get failure() {
			return failure;
		}
	};
}
export type OrderImpact = ReturnType<typeof orderImpact>;
