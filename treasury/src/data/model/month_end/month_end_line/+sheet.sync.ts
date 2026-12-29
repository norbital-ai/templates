import { sync, type QueryRow } from '@norbital-ai/fuselage';
import { monthStart } from '../../../../service/calculations/+service.ts';
import { closingBook } from '../../../../service/treasury/io.js';
import { monthEndExportRow, monthEndFrom } from '../../../../service/treasury/+service.ts';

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
			name: 'row',
			where: { month: { eq: month } },
			limit: 1
		});
		const found = month_end.rows[0];
		if (found?.source === 'excel') return yield* ctx.refuse('errors.month_imported');
		if (found?.is_locked === true) {
			const lines: QueryRow<'month_end_line', 'default', 'month_end'>[] = [];
			yield* ctx.query.month_end_line(
				{
					name: 'default',
					where: { month_end: { eq: found.id } },
					limit: 500,
					omit: ['month_end']
				},
				function* (batch) {
					lines.push(...batch);
				}
			);
			return lines.sort((a, b) => a.bank_code.localeCompare(b.bank_code)).map(monthEndExportRow);
		}
		const book = yield* closingBook(ctx, month);
		return monthEndFrom(month, book.drawdown, book.facility, book.fx_rate).lines.map(
			monthEndExportRow
		);
	}
});
