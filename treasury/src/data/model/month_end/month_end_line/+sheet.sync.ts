import { sync } from '@norbital-ai/fuselage';
import { monthEnd, monthStart } from '../../../../lib/calculations.js';
import {
	FACILITY_FIELDS,
	MONTH_END_LINE_FIELDS,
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
		const { month_end } = yield* ctx.query({
			month_end: {
				where: { month: { eq: month }, source: { eq: 'portal' }, is_locked: { eq: true } },
				fields: ['month'],
				lines: {
					fields: [
						'bank_code',
						'product',
						'reference',
						'supplier',
						'currency',
						'amount',
						'fx_rate_to_usd',
						'amount_usd',
						'interest_rate_pct',
						'day_count_basis',
						'start_date',
						'due_date',
						'tenor_days',
						'accrued_days',
						'accrued_interest',
						'interest_to_maturity',
						'charges'
					]
				},
				limit: 1
			}
		});
		const locked = month_end.rows[0];
		if (locked !== undefined) return locked.lines.map(monthEndExportRow);
		const { drawdown, facility, fx_rate } = yield* ctx.query({
			drawdown: {
				where: monthEndLines(month),
				fields: [...MONTH_END_LINE_FIELDS],
				supplier: { fields: ['name'] },
				charges: { fields: ['amount', 'fx_rate_to_usd', 'stage'] }
			},
			facility: { fields: [...FACILITY_FIELDS], bank: { fields: ['code'] } },
			fx_rate: rateDates(monthEnd(month))
		});
		const rates = ratesRead(fx_rate.rows);
		return monthEndFrom(
			month,
			drawdown.rows,
			facility.rows,
			rates === null ? [] : (yield* ctx.query({ fx_rate: rates })).fx_rate.rows
		).lines.map(monthEndExportRow);
	}
});
