import {
	automation,
	type AutomationCtx,
	type Id,
	type PlainDate,
	type ReadAnswer
} from '@norbital-ai/fuselage';
import { monthEnd, monthStart } from '../lib/calculations.js';
import {
	FACILITY_FIELDS,
	MONTH_END_LINE_FIELDS,
	monthEndFrom,
	monthEndLines,
	rateDates,
	ratesRead
} from '../lib/treasury.js';
/** Calculate every source page and freeze its detail and totals in one native write. */
export default automation({
	mode: 'call',
	description: 'Close a month with a calculated, frozen snapshot.',
	input: { month: { kind: 'date' } },
	policies: ['month_end_closing'],
	run: function* (input, ctx) {
		const month = monthStart(input.month);
		const existing = (yield* ctx.query({
			month_end: {
				where: { month: { eq: month } },
				fields: ['revision', 'source', 'is_locked'],
				limit: 1
			}
		})).month_end.rows[0];
		if (existing?.source === 'excel') return yield* ctx.refuse('errors.month_imported');
		if (existing?.is_locked) return yield* ctx.refuse('errors.month_locked');
		const book = yield* closingBook(ctx, month, existing === undefined ? [] : [existing.id]);
		const report = monthEndFrom(month, book.drawdown, book.facility, book.fx_rate);
		const set = { ...report.figures, is_locked: true, locked_at: ctx.now };
		if (existing === undefined)
			yield* ctx.act({ 'month_end.create': [{ month, ...set, lines: report.lines }] });
		else
			yield* ctx.act({
				'month_end.update': [
					{
						target: existing,
						set: { ...set, lines: { delete: book.month_end_line, create: report.lines } }
					}
				]
			});
	}
});
function* closingBook(ctx: AutomationCtx, month: PlainDate, ids: readonly Id<'month_end'>[]) {
	const request = {
		drawdown: {
			where: monthEndLines(month),
			fields: [...MONTH_END_LINE_FIELDS],
			limit: 500,
			supplier: { fields: ['name'] },
			charges: { fields: ['amount', 'fx_rate_to_usd', 'stage'] }
		},
		facility: {
			limit: 500,
			fields: [...FACILITY_FIELDS],
			bank: { fields: ['code'] }
		},
		month_end_line: {
			where: { month_end: { in: ids } },
			limit: 500,
			fields: ['revision', 'month_end']
		}
	} as const;
	type Book = ReadAnswer<typeof request>;
	const drawdown: Book['drawdown']['rows'][number][] = [];
	const facility: Book['facility']['rows'][number][] = [];
	const month_end_line: Book['month_end_line']['rows'][number][] = [];
	// Closing must read the whole book, never freeze a truncated page. Native run budgets fail the write atomically.
	yield* ctx.query({ drawdown: request.drawdown }, function* (batch) {
		drawdown.push(...batch);
	});
	yield* ctx.query({ facility: request.facility }, function* (batch) {
		facility.push(...batch);
	});
	// the month-end rate of each currency: its latest on or before the month-end
	const found = (yield* ctx.query({ fx_rate: rateDates(monthEnd(month)) })).fx_rate.rows;
	const rates = ratesRead(found);
	const fx_rate = rates === null ? [] : (yield* ctx.query({ fx_rate: rates })).fx_rate.rows;
	if (ids.length > 0) {
		yield* ctx.query({ month_end_line: request.month_end_line }, function* (batch) {
			month_end_line.push(...batch);
		});
	}
	return { drawdown, facility, fx_rate, month_end_line };
}
