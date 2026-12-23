// The team's daily limit as an order's form holds it, before the save that the server would refuse.
import type { Id, PlainDate } from '@norbital-ai/fuselage';
import type { PageContext } from '@norbital-ai/fuselage/page';
import { observe_once } from '@norbital-ai/ui/effect';
import { BigDecimal } from 'effect';
import { overLimit, sellingLimitsRead } from './selling-limit.js';

export type SellingNow = {
	/** `null`: not saved yet. */
	readonly order: Id<'orders'> | null;
	readonly owner: Id<'sys_user'>;
	readonly on: PlainDate;
	/** What the form's lines come to, in tonnes. */
	readonly asked: BigDecimal.BigDecimal;
};

/** `now` is `null` where no limit applies: a purchase, or a form that writes nothing. */
export function sellingLimit(ctx: PageContext, now: () => SellingNow | null) {
	const selling = $derived(now());
	const limits = $derived(
		selling && ctx.catalog?.selling_limits ? ctx.query({ selling_limits: sellingLimitsRead }) : null
	);
	const limited = $derived((limits?.current?.selling_limits.rows.length ?? 0) > 0);
	const owner = $derived(limited ? (selling?.owner ?? null) : null);
	const on = $derived(selling?.on ?? null);
	const order = $derived(selling?.order ?? null);
	// a colleague's orders are not the reader's to read, so the server tells the team's total for the day
	const day = observe_once(() =>
		owner === null || on === null
			? null
			: ctx.run('team_day', { owner, on, ...(order === null ? {} : { order }) })
	);
	/** What is over the limit, for `errors.selling_limit`; `null` while within it, or not yet known. */
	const over = $derived.by(() => {
		const told = day.current;
		const limit = limits?.current?.selling_limits.rows.find(({ team }) => team?.id === told?.team);
		if (!selling || !told || !limit) return null;
		return overLimit(limit, selling.on, BigDecimal.fromStringUnsafe(told.sold), selling.asked);
	});
	return {
		get over() {
			return over;
		},
		get error() {
			return limits?.error ?? day.error ?? null;
		}
	};
}
