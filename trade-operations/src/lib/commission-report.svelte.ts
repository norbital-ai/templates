// A month's commission table as a page holds it: worked out by the server for whoever asks (`month_commission`), kept
// while nothing behind it changes, shared between a figure and the table it opens.
import type { PlainDate } from '@norbital-ai/fuselage';
import type { PageContext } from '@norbital-ai/fuselage/page';
import { Effect } from 'effect';
import { commissionWatch, type CommissionRow } from './monthly-commission.js';
import { firstOfMonth } from './period.js';
import { cachedReport, createReportCache, viewerCacheKey } from './report-cache.svelte.js';

/** Whose commission is asked for. The server refuses everyone's to whoever does not answer for it. */
export type CommissionScope = 'mine' | 'everyone';
/** What the reader may ask for, the widest first; nothing for who neither earns nor answers for commission. */
export const commissionScopes = (ctx: PageContext): readonly CommissionScope[] => {
	const admin = ctx.actor?.kind === 'member' && ctx.actor.admin;
	const holds = (...names: readonly string[]) => ctx.policies.some((name) => names.includes(name));
	return [
		...(admin || holds('manager', 'finance') ? (['everyone'] as const) : []),
		...(admin || holds('manager', 'sales') ? (['mine'] as const) : [])
	];
};

const commissions = createReportCache<readonly CommissionRow[]>();
/** Nothing is read while `of` is `null`. */
export function commissionReport(
	ctx: PageContext,
	of: () => CommissionScope | null,
	month: () => PlainDate
) {
	const scope = $derived(of());
	const period = $derived(firstOfMonth(month()));
	const watch = $derived(
		scope === null
			? null
			: commissionWatch(period, ctx.catalog?.trade_lines?.output === 'commercial')
	);
	const matched = $derived(watch && ctx.query(watch.matched));
	const counted = $derived(watch && ctx.query(watch.counted));
	// a rule that changes is noticed by whoever may read the rules
	const rules = $derived(
		scope !== null && ctx.catalog?.commission_rules
			? ctx.query({ commission_rules: { aggregate: { count: true, max: ['updated_at'] } } })
			: null
	);
	const report = cachedReport(commissions, {
		key: () => (scope === null ? null : `${viewerCacheKey(ctx)}:${scope}:${period}`),
		first: () =>
			matched?.current && counted?.current && (rules === null || rules.current)
				? [matched.current, counted.current, rules?.current ?? null]
				: undefined,
		load: () =>
			ctx
				.run('month_commission', { of: scope ?? 'mine', month: period })
				.pipe(Effect.map(({ rows }) => rows))
	});
	return {
		get period() {
			return period;
		},
		get rows() {
			return report.current ?? null;
		},
		get failed() {
			return Boolean(matched?.error || counted?.error || rules?.error || report.error);
		}
	};
}
