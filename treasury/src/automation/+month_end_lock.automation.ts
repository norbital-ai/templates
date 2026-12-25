import {
	automation,
	type AutomationCtx,
	type Id,
	type PlainDate,
	type QueryRow
} from '@norbital-ai/fuselage';
import { monthEnd, monthStart } from '../lib/calculations.js';
import { monthEndFrom, monthEndLines, rateDates, ratesRead } from '../lib/treasury.js';
/** Calculate every source page and freeze its detail and totals in one native write. */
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
function* closingBook(ctx: AutomationCtx, month: PlainDate, ids: readonly Id<'month_end'>[]) {
	const drawdown: QueryRow<'drawdown', 'month_end'>[] = [];
	const facility: QueryRow<'facility', 'terms'>[] = [];
	const month_end_line: QueryRow<'month_end_line', 'default', 'month_end'>[] = [];
	// Closing must read the whole book, never freeze a truncated page. Native run budgets fail the write atomically.
	yield* ctx.query.drawdown(
		{ name: 'month_end', where: monthEndLines(month), limit: 500 },
		function* (batch) {
			drawdown.push(...batch);
		}
	);
	yield* ctx.query.facility({ name: 'terms', limit: 500 }, function* (batch) {
		facility.push(...batch);
	});
	// the month-end rate of each currency: its latest on or before the month-end
	const found = yield* ctx.query.fx_rate({ name: 'rates', ...rateDates(monthEnd(month)) });
	const rates = ratesRead(found.rows);
	const fx_rate =
		rates === null ? [] : (yield* ctx.query.fx_rate({ name: 'rates', ...rates })).rows;
	if (ids.length > 0) {
		yield* ctx.query.month_end_line(
			{ name: 'default', where: { month_end: { in: ids } }, limit: 500, omit: ['month_end'] },
			function* (batch) {
				month_end_line.push(...batch);
			}
		);
	}
	return { drawdown, facility, fx_rate, month_end_line };
}
