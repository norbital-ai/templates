// A month's commission table as a page holds it: read once, kept while nothing behind it changes, shared between a
// figure and the table it opens.
import type { PlainDate } from '@norbital-ai/fuselage';
import type { PageContext } from '@norbital-ai/fuselage/page';
import {
	commissionMark,
	commissionRead,
	monthOf,
	readCommission,
	type CommissionBook
} from './monthly-commission.js';
import { cachedReport, createReportCache, viewerCacheKey } from './report-cache.svelte.js';

const commissions = createReportCache<CommissionBook>();
/**
 * The commission of everyone the reader's policies let them see: their own as a salesperson, their team's and that of
 * every team under it as a manager. Nothing is read while `shown` says no.
 */
export function commissionReport(ctx: PageContext, month: () => PlainDate, shown: () => boolean) {
	const period = $derived(monthOf(month()));
	const commercial = $derived(ctx.catalog?.trade_lines?.output === 'commercial');
	const request = $derived(commissionRead(period));
	const first = $derived(shown() ? ctx.query(request) : null);
	const key = $derived(first ? `commission:${viewerCacheKey(ctx)}:${period}` : null);
	const report = cachedReport(commissions, {
		key: () => key,
		first: () => first?.current,
		now: (): string | undefined => (changes?.current ? commissionMark(changes.current) : undefined),
		load: (answer) => readCommission(ctx, request, answer, period, commercial)
	});
	// the invoices, payments and invoice lines it was worked out from, watched while it is held
	const changes = $derived(report.current === undefined ? null : ctx.query(report.current.changes));
	return {
		get period() {
			return period;
		},
		get rows() {
			return report.current?.rows ?? null;
		},
		get failed() {
			return Boolean(
				first?.error ||
				report.error ||
				(report.current !== undefined && report.current.rows === null && !report.pending)
			);
		}
	};
}
