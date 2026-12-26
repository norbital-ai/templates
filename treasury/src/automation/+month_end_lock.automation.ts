import { automation } from '@norbital-ai/fuselage';
import { monthStart } from '../lib/calculations.js';
import { closingBook } from '../lib/closing.js';
import { monthEndFrom } from '../lib/treasury.js';

export default automation({
	mode: 'call',
	description: 'automations.month_end_lock.description',
	input: { month: { kind: 'date' } },
	policies: ['month_end_closing'],
	run: function* (input, ctx) {
		const month = monthStart(input.month);
		const existing = (yield* ctx.query.month_end({
			name: 'row',
			where: { month: { eq: month } },
			limit: 1
		})).rows[0];
		if (existing?.source === 'excel') return yield* ctx.refuse('errors.month_imported');
		if (existing?.is_locked) return yield* ctx.refuse('errors.month_locked');
		const book = yield* closingBook(ctx, month, existing === undefined ? [] : [existing.id]);
		const report = monthEndFrom(month, book.drawdown, book.facility, book.fx_rate);
		const set = { ...report.figures, is_locked: true, locked_at: ctx.now };
		if (existing === undefined)
			yield* ctx.create.month_end([{ month, ...set, lines: report.lines }]);
		else
			yield* ctx.update.month_end([
				{
					target: existing,
					set: { ...set, lines: { delete: book.month_end_line, create: report.lines } }
				}
			]);
	}
});
