import { automation } from '@norbital-ai/fuselage';
import { monthStart } from '../service/calculations/+service.ts';
import { closingBook } from '../service/treasury/io.js';
import { PRODUCT_CODES } from '../service/products/+service.ts';
import { monthEndFrom } from '../service/treasury/+service.ts';

const FIGURES = {
	credit_line: { kind: 'text', optional: true },
	bank_borrowings: { kind: 'text', optional: true },
	letters_of_credit: { kind: 'text', optional: true },
	term_bills: { kind: 'text', optional: true },
	banker_guarantee: { kind: 'text', optional: true },
	total_utilised: { kind: 'text', optional: true },
	available: { kind: 'text', optional: true },
	accrued_interest: { kind: 'text', optional: true },
	highest_rate_pct: { kind: 'text', optional: true },
	lowest_rate_pct: { kind: 'text', optional: true },
	simple_average_rate_pct: { kind: 'text', optional: true },
	weighted_average_rate_pct: { kind: 'text', optional: true },
	average_tenor_days: { kind: 'text', optional: true }
} as const;

const LINE = {
	kind: 'object',
	many: true,
	fields: {
		drawdown: { kind: 'ref', to: 'drawdown' },
		bank_code: { kind: 'text' },
		product: { kind: 'enum', values: PRODUCT_CODES },
		reference: { kind: 'text', optional: true },
		supplier: { kind: 'text', optional: true },
		currency: { kind: 'currency' },
		amount: { kind: 'text' },
		fx_rate_to_usd: { kind: 'text' },
		amount_usd: { kind: 'text' },
		interest_rate_pct: { kind: 'text', optional: true },
		day_count_basis: { kind: 'enum', values: ['actual_360', 'actual_365'] },
		start_date: { kind: 'date', optional: true },
		due_date: { kind: 'date', optional: true },
		tenor_days: { kind: 'int', optional: true },
		accrued_days: { kind: 'int', optional: true },
		accrued_interest: { kind: 'text', optional: true },
		interest_to_maturity: { kind: 'text', optional: true },
		charges: { kind: 'text' }
	}
} as const;

export default automation({
	mode: 'call',
	description: 'automations.month_end_preview.description',
	input: { month: { kind: 'date' } },
	output: {
		kind: 'union',
		by: 'kind',
		arms: {
			locked_imported: {
				report_id: { kind: 'ref', to: 'month_end' },
				figures: { kind: 'object', fields: FIGURES }
			},
			locked: {
				report_id: { kind: 'ref', to: 'month_end' },
				figures: { kind: 'object', fields: FIGURES }
			},
			live: {
				report_id: { kind: 'ref', to: 'month_end', optional: true },
				source: { kind: 'enum', values: ['portal', 'excel'], optional: true },
				figures: { kind: 'object', fields: FIGURES },
				lines: LINE
			}
		}
	},
	policies: ['reports'],
	starters: ['treasury', 'finance', 'viewer'],
	run: function* (input, ctx) {
		const month = monthStart(input.month);
		const stored = (yield* ctx.query.month_end({
			name: 'row',
			where: { month: { eq: month } },
			limit: 1
		})).rows[0];
		if (stored?.is_locked === true) {
			const figures = {
				credit_line: stored.credit_line,
				bank_borrowings: stored.bank_borrowings,
				letters_of_credit: stored.letters_of_credit,
				term_bills: stored.term_bills,
				banker_guarantee: stored.banker_guarantee,
				total_utilised: stored.total_utilised,
				available: stored.available,
				accrued_interest: stored.accrued_interest,
				highest_rate_pct: stored.highest_rate_pct,
				lowest_rate_pct: stored.lowest_rate_pct,
				simple_average_rate_pct: stored.simple_average_rate_pct,
				weighted_average_rate_pct: stored.weighted_average_rate_pct,
				average_tenor_days: stored.average_tenor_days
			};
			return stored.source === 'excel'
				? { kind: 'locked_imported' as const, report_id: stored.id, figures }
				: { kind: 'locked' as const, report_id: stored.id, figures };
		}
		const book = yield* closingBook(ctx, month);
		const computed = monthEndFrom(month, book.drawdown, book.facility, book.fx_rate);
		return {
			kind: 'live' as const,
			...(stored === undefined ? {} : { report_id: stored.id, source: stored.source }),
			figures: computed.figures,
			lines: computed.lines
		};
	}
});
