// Client-only runes store for monthly commission report watching and caching.
import type { PlainDate } from '@norbital-ai/fuselage';
import type { PageContext } from '@norbital-ai/fuselage/page';
import { Effect } from 'effect';
import type { CommissionRow } from '../service/commission/+service.js';
import { endOfMonth, firstOfMonth } from '../service/period/+service.js';
import { cachedReport, createReportCache, viewerCacheKey } from './report-cache.svelte.js';

export type CommissionScope = 'mine' | 'everyone';

export const commissionScopes = (ctx: PageContext): readonly CommissionScope[] => {
	const admin = ctx.actor?.kind === 'member' && ctx.actor.admin;
	const holds = (...names: readonly string[]) => ctx.policies.some((name) => names.includes(name));
	return [
		...(admin || holds('manager', 'finance') ? (['everyone'] as const) : []),
		...(admin || holds('manager', 'sales') ? (['mine'] as const) : [])
	];
};

const changeMarks = { count: true, max: ['updated_at'] as const } as const;
const commissionWatch = ({ query }: PageContext, period: PlainDate) => ({
	matched: query.source_payments({
		name: 'matched',
		as_of: 'approved',
		where: {
			active: { eq: true },
			kind: { in: ['receipt', 'refund'] as const },
			invoice: { is_null: false },
			settled_on: { gte: period, lte: endOfMonth(period) },
			order: { is: { direction: { eq: 'sales' as const }, linked: { eq: true } } }
		},
		limit: 5000
	}),
	payments: query.source_payments({
		name: 'row',
		where: {
			active: { eq: true },
			kind: { in: ['receipt', 'refund'] },
			invoice: { is_null: false }
		},
		aggregate: changeMarks
	}),
	invoices: query.transactions({
		name: 'row',
		where: { kind: { eq: 'invoice' }, status: { eq: 'issued' } },
		aggregate: changeMarks
	}),
	lines: query.trade_lines({
		name: 'commission',
		where: { direction: { eq: 'sales' }, kind: { eq: 'invoice' } },
		aggregate: changeMarks
	}),
	floors: query.pricing_floors({ name: 'book', aggregate: changeMarks })
});

const commissions = createReportCache<readonly CommissionRow[]>();

export function commissionReport(
	ctx: PageContext,
	of: () => CommissionScope | null,
	month: () => PlainDate
) {
	const scope = $derived(of());
	const period = $derived(firstOfMonth(month()));
	const watch = $derived(scope === null ? null : Object.values(commissionWatch(ctx, period)));
	const rules = $derived(
		scope !== null && ctx.catalog?.commission_rules
			? ctx.query.commission_rules({
					name: 'default',
					aggregate: { count: true, max: ['updated_at'] }
				})
			: null
	);
	const report = cachedReport(commissions, {
		key: () => (scope === null ? null : `${viewerCacheKey(ctx)}:${scope}:${period}`),
		first: () =>
			watch?.every(({ current }) => current) && (rules === null || rules.current)
				? [...watch.map(({ current }) => current), rules?.current ?? null]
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
			return Boolean(watch?.some(({ error }) => error) || rules?.error || report.error);
		}
	};
}
