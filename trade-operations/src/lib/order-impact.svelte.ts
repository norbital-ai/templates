// What one sales order does to the others, live and in words: `orderImpactOf` over what is committed and the order as it
// stands now, whichever of the two changes. It is only ever read: nothing of it is stored.
import type { PageContext } from '@norbital-ai/fuselage/page';
import { answerText, answerTone, shownQty, shownText, shownUnit, stockReadFor } from './cover.js';
import { orderImpactOf, type Affected, type OrderNow } from './order-impact.js';
import type { Delivery } from './projection.js';

export type ImpactRow = {
	readonly $id: string;
	readonly part: 'own' | 'short' | 'less';
	readonly name: string;
	readonly product: string;
	readonly owner: string | null;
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

/** `now` is `null` where there is nothing to work out (a purchase, or a reader of no stock): then nothing is read. */
export function orderImpact(ctx: PageContext, now: () => OrderNow | null) {
	const clock = ctx.clock('minute');
	const day = ctx.clock('day');
	const order = $derived(now());
	const read = $derived(order === null ? null : stockReadFor(ctx));
	// the read is live: it changes when an order, a reservation or Kingdee's stock does. Whatever changed, and however
	// much of it, one frame works it out once.
	const found = $derived(
		order && read?.current
			? orderImpactOf(read.current, order, { today: day.today, now: Date.parse(clock.now) })
			: null
	);
	const worked = $derived.by(() => {
		if (!found) return null;
		const sources = new Map<string, Affected>();
		const rows = found.affected.map((each): ImpactRow => {
			const { part, product, delivery, was } = each;
			const { unit } = product.parts;
			const { orderNumber, batchLabel } = delivery.line;
			const id = `${part}:${delivery.line.lineId}`;
			sources.set(id, each);
			return {
				$id: id,
				part,
				name: [part === 'own' ? ctx.t('cover.impact.own') : orderNumber, batchLabel]
					.filter(Boolean)
					.join(' '),
				product: product.product,
				owner: delivery.line.ownerName,
				date: delivery.line.date,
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
		});
		return { rows, sources };
	});
	const rows = $derived(worked?.rows ?? null);
	/** The outcome in one line, said in the heading: this order's own answer, then the others'. */
	const outcome = $derived.by(() => {
		const count = rows?.filter(({ part }) => part === 'short').length ?? 0;
		return [
			...(found?.passed ? [ctx.t('cover.impact.own_passed')] : []),
			...(rows?.some(({ part, short }) => part === 'own' && short)
				? [ctx.t('cover.impact.own_short')]
				: []),
			count > 0 ? ctx.t('cover.impact.makes_short', { count }) : ctx.t('cover.impact.nobody')
		].join(' · ');
	});
	return {
		get rows() {
			return rows;
		},
		get saved() {
			return order !== null && order.order !== null && order.written === null;
		},
		/** A delivery of its own is dated before today, and so is not counted. */
		get passed() {
			return found?.passed ?? false;
		},
		get outcome() {
			return outcome;
		},
		/** How many deliveries are short, this order's own and those it makes so: the tab's counter. */
		get short() {
			return rows?.filter((row) => row.short).length ?? 0;
		},
		get failure() {
			return read?.error?.message ?? null;
		},
		sourceOf: (id: string) => worked?.sources.get(id)
	};
}
export type OrderImpact = ReturnType<typeof orderImpact>;
