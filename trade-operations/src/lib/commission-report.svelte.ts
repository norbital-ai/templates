// A month's commission table as a page holds it: read once, kept while nothing behind it changes, shared between a
// figure and the table it opens.
import type { PlainDate } from '@norbital-ai/fuselage';
import type { PageContext } from '@norbital-ai/fuselage/page';
import { Effect } from 'effect';
import { commissionRead, monthOf, readCommission } from './monthly-commission.js';
import { cachedReport, viewerCacheKey, watermarkOf } from './report-cache.svelte.js';
import { commissionBoardCache } from './report-caches.js';

/**
 * The commission of everyone the reader's policies let them see: their own as a salesperson, their team's and that of
 * every team under it as a manager. Nothing is read while `shown` says no.
 */
export function commissionReport(ctx: PageContext, month: () => PlainDate, shown: () => boolean) {
	const period = $derived(monthOf(month()));
	const commercial = $derived(ctx.catalog?.source_sales_lines?.output === 'commercial');
	const request = $derived(commissionRead(period, commercial));
	const first = $derived(shown() ? ctx.query(request) : null);
	const state = cachedReport(commissionBoardCache, {
		key: () => (first?.current ? `commission:${viewerCacheKey(ctx)}:${period}` : null),
		watermark: () => watermarkOf(first?.current),
		load: () =>
			first?.current
				? readCommission(ctx, request, first.current, period, commercial)
				: Effect.succeed([])
	});
	return {
		get period() {
			return period;
		},
		get rows() {
			return state.current ?? null;
		},
		get failed() {
			return Boolean(state.error || first?.error);
		}
	};
}
