import { automation, type QueryRow } from '@norbital-ai/fuselage';
import { monthEnd, monthStart } from '../service/calculations/+service.ts';
import { closingBook } from '../service/treasury/io.js';
import { monthEndFrom, monthEndLines, openAt } from '../service/treasury/+service.ts';

export default automation({
	mode: 'call',
	description: 'automations.month_end_lock.description',
	input: { month: { kind: 'date' } },
	policies: ['month_end_closing'],
	starters: ['treasury'],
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
		// a change decided after the lock would never enter the month, whether its old or its new figures belong to it
		const lines: QueryRow<'drawdown', 'month_end'>[] = [...book.drawdown];
		yield* ctx.query.drawdown(
			{ name: 'month_end', where: monthEndLines(month), limit: 500 },
			function* (batch) {
				lines.push(...batch);
			}
		);
		const waiting = lines.find((l) => l.$approval !== undefined && openAt(l, monthEnd(month)));
		if (waiting !== undefined)
			return yield* ctx.refuse('errors.month_waiting', {
				values: { line: waiting.bank_reference ?? `${waiting.currency} ${waiting.amount}` }
			});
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
