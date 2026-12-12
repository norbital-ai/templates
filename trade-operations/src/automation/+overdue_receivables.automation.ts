import { automation } from '@norbital-ai/fuselage';
import { agingSummary, estimateAging, overdueTotals, readAgingAt } from '../lib/reports.js';

/**
 * Computes workspace-wide overdue receivable totals per currency on the server so the dashboard
 * never downloads the multi-megabyte `source_receivables` shards to the browser.
 */
export default automation({
	description: 'automations.overdue_receivables.description',
	mode: 'call',
	input: {
		as_of: { kind: 'date' }
	},
	output: {
		kind: 'object',
		fields: {
			totals: {
				kind: 'object',
				many: true,
				fields: {
					currency: { kind: 'text' },
					customers: { kind: 'int' },
					overdue: { kind: 'text' }
				}
			}
		}
	},
	policies: ['manager'],
	run: function* (input, ctx) {
		const aging = yield* readAgingAt(ctx, input.as_of, true, {
			transactions: false,
			integrations: true,
			parties: false
		});
		if (aging.incomplete) return yield* ctx.refuse('errors.aging_incomplete');
		if (!aging.rows) return yield* ctx.refuse('errors.aging_incomplete');
		const rows = aging.heads.length ? estimateAging(aging.rows) : aging.rows;
		return {
			totals: overdueTotals(agingSummary(rows))
		};
	}
});
