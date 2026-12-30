// Client-only runes store for monthly commission report watching and caching.
import type { PlainDate } from '@norbital-ai/fuselage';
import type { PageContext } from '@norbital-ai/fuselage/page';
import { Effect } from 'effect';
import type { CommissionRow } from '../service/commission/+service.js';
import { endOfMonth, firstOfMonth } from '../service/period/+service.js';
import { cachedReport, createReportCache, viewerCacheKey } from './report-cache.svelte.js';

export type CommissionScope = 'mine' | 'everyone';
export type CommissionCtx = PageContext<'manager' | 'finance' | 'sales' | 'sales_all_orders'>;

export const commissionScopes = (ctx: PageContext): readonly CommissionScope[] => [
	...(ctx.for('manager', 'finance') !== null ? (['everyone'] as const) : []),
	...(ctx.for('manager', 'sales', 'sales_all_orders') !== null ? (['mine'] as const) : [])
];

const changeMarks = { count: true, max: ['updated_at'] as const } as const;
const commissionWatch = ({ query }: CommissionCtx, period: PlainDate) => ({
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
	const commCtx = $derived(ctx.for('manager', 'finance', 'sales', 'sales_all_orders'));
	const scope = $derived(of());
	const period = $derived(firstOfMonth(month()));
	const watch = $derived(
		scope === null || commCtx === null ? null : Object.values(commissionWatch(commCtx, period))
	);
	const rulesCtx = $derived(ctx.for('manager', 'finance'));
	const rules = $derived(
		scope !== null && rulesCtx !== null
			? rulesCtx.query.commission_rules({
					name: 'default',
					aggregate: { count: true, max: ['updated_at'] }
				})
			: null
	);
	const report = cachedReport(commissions, {
		key: () =>
			scope === null || commCtx === null ? null : `${viewerCacheKey(ctx)}:${scope}:${period}`,
		first: () =>
			watch?.every(({ current }) => current) && (rules === null || rules.current)
				? [...watch.map(({ current }) => current), rules?.current ?? null]
				: undefined,
		load: () =>
			commCtx === null
				? Effect.succeed<readonly CommissionRow[]>([])
				: commCtx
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
