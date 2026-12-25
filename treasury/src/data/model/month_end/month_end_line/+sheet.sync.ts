import { Effect } from 'effect';
import { sync } from '@norbital-ai/fuselage';
import { monthEnd, monthStart } from '../../../../lib/calculations.js';
import {
	monthEndFrom,
	monthEndExportRow,
	monthEndLines,
	rateDates,
	ratesRead
} from '../../../../lib/treasury.js';

/**
 * The month-end export: a locked month's copied lines, or for a month not locked the live figures, one row per line
 * open at the month-end. Export only; the page passes the month.
 */
export default sync('month_end_line', 'sheet', {
	with: 'file',
	parser: ['xlsx', 'csv'],
	context: { month: { kind: 'date' } },
	schema: {
		bank: { kind: 'text' },
		product: { kind: 'text', optional: true },
		reference: { kind: 'text', optional: true },
		supplier: { kind: 'text', optional: true },
		currency: { kind: 'text' },
		amount: { kind: 'decimal', scale: 2 },
		fx_rate_to_usd: { kind: 'decimal', scale: 12 },
		amount_usd: { kind: 'decimal', scale: 2, optional: true },
		rate_pct: { kind: 'decimal', scale: 6, optional: true },
		day_count_basis: { kind: 'text' },
		start_date: { kind: 'date', optional: true },
		due_date: { kind: 'date', optional: true },
		tenor_days: { kind: 'int', optional: true },
		accrued_days: { kind: 'int', optional: true },
		accrued_interest: { kind: 'decimal', scale: 2, optional: true },
		accrued_interest_usd: { kind: 'decimal', scale: 2, optional: true },
		interest_to_maturity: { kind: 'decimal', scale: 2, optional: true },
		charges_usd: { kind: 'decimal', scale: 2, optional: true },
		total_payable: { kind: 'decimal', scale: 2, optional: true }
	},
	write: function* ({ context }, ctx) {
		const month = monthStart(context.month);
		const month_end = yield* ctx.query.month_end({
			name: 'default',
			where: { month: { eq: month }, source: { eq: 'portal' }, is_locked: { eq: true } },
			limit: 1
		});
		const locked = month_end.rows[0];
		if (locked !== undefined) return locked.lines.map(monthEndExportRow);
		const { drawdown, facility, fx_rate } = yield* Effect.all(
			{
				drawdown: ctx.query.drawdown({
					name: 'month_end',
					where: monthEndLines(month)
				}),
				facility: ctx.query.facility({ name: 'terms' }),
				fx_rate: ctx.query.fx_rate({ name: 'rates', ...rateDates(monthEnd(month)) })
			},
			{ concurrency: 'unbounded' }
		);
		const rates = ratesRead(fx_rate.rows);
		return monthEndFrom(
			month,
			drawdown.rows,
			facility.rows,
			rates === null ? [] : (yield* ctx.query.fx_rate({ name: 'rates', ...rates })).rows
		).lines.map(monthEndExportRow);
	}
});
