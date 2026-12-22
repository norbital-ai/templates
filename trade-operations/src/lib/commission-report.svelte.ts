// A month's commission table as a page holds it: read once, kept while nothing behind it changes, shared between a
// figure and the table it opens.
import type { PlainDate } from '@norbital-ai/fuselage';
import type { PageContext } from '@norbital-ai/fuselage/page';
import {
	commissionMark,
	commissionRead,
	readCommission,
	type MonthCommission
} from './monthly-commission.js';
import { firstOfMonth } from './period.js';
import { cachedReport, createReportCache, viewerCacheKey } from './report-cache.svelte.js';

const commissions = createReportCache<MonthCommission>();
/**
 * The commission of everyone the reader's policies let them see: their own as a salesperson, their team's and that of
 * every team under it as a manager. Nothing is read while `shown` says no.
 */
export function commissionReport(ctx: PageContext, month: () => PlainDate, shown: () => boolean) {
	const period = $derived(firstOfMonth(month()));
	const commercial = $derived(ctx.catalog?.trade_lines?.output === 'commercial');
	/** Whoever answers for commission sees everyone's; a salesperson their own. */
	const owner = $derived(
		ctx.actor?.kind === 'member' && !ctx.catalog?.commission_overrides ? ctx.actor.id : null
	);
	const request = $derived(commissionRead(period));
	const first = $derived(shown() ? ctx.query(request) : null);
	const key = $derived(first ? `commission:${viewerCacheKey(ctx)}:${period}` : null);
	const report = cachedReport(commissions, {
		key: () => key,
		first: () => first?.current,
		now: (): string | undefined => (changes?.current ? commissionMark(changes.current) : undefined),
		load: (answer) => readCommission(ctx, request, answer, period, { commercial, owner })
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
			return Boolean(first?.error || report.error);
		}
	};
}
