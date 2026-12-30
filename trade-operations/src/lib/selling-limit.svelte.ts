// Client-only runes store for daily team selling limit check on an order form.
import type { Id, PlainDate } from '@norbital-ai/fuselage';
import type { ScaledDecimal } from '@norbital-ai/fuselage/pure';
import type { PageContext } from '@norbital-ai/fuselage/page';
import { observe_once } from '@norbital-ai/ui/effect';
import { overLimit, sellingLimitsRead } from '../service/reservation/+service.js';

export type SellingNow = {
	readonly order: Id<'orders'> | null;
	readonly owner: Id<'sys_user'>;
	readonly on: PlainDate;
	readonly asked: ScaledDecimal;
};

export function sellingLimit(ctx: PageContext, now: () => SellingNow | null) {
	const selling = $derived(now());
	const limitCtx = $derived(ctx.with({ query: { selling_limits: 'default' }, run: ['team_day'] }));
	const limits = $derived(
		selling && limitCtx !== null ? limitCtx.query.selling_limits(sellingLimitsRead) : null
	);
	const limited = $derived((limits?.current?.rows.length ?? 0) > 0);
	const owner = $derived(limited ? (selling?.owner ?? null) : null);
	const on = $derived(selling?.on ?? null);
	const order = $derived(selling?.order ?? null);
	const day = observe_once(() =>
		owner === null || on === null || limitCtx === null
			? null
			: limitCtx.run('team_day', { owner, on, ...(order === null ? {} : { order }) })
	);
	const over = $derived.by(() => {
		const told = day.current;
		const limit = limits?.current?.rows.find(({ team }) => team?.id === told?.team);
		if (!selling || !told || !limit) return null;
		return overLimit(limit, selling.on, told.sold, selling.asked);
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
