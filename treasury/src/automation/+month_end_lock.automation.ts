import { automation, type AutomationCtx, type Id, type ReadAnswer } from '@norbital-ai/fuselage';
import { monthStart } from '../lib/calculations.js';
import { FACILITY_FIELDS, MONTH_END_LINE_FIELDS, monthEndFrom } from '../lib/treasury.js';
/** Calculate every source page and freeze its detail and totals in one native write. */
export default automation({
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
		const book = yield* closingBook(ctx, existing === undefined ? [] : [existing.id]);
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
function* closingBook(ctx: AutomationCtx, ids: readonly Id<'month_end'>[]) {
	const request = {
		drawdown: {
			where: { status: { in: ['applied', 'active', 'settled'] } },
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
		fx_rate: { limit: 500, fields: ['currency', 'rate_date', 'usd_per_unit'] },
		month_end_line: {
			where: { month_end: { in: ids } },
			limit: 500,
			fields: ['revision', 'month_end']
		}
	} as const;
	type Book = ReadAnswer<typeof request>;
	const drawdown: Book['drawdown']['rows'][number][] = [];
	const facility: Book['facility']['rows'][number][] = [];
	const fx_rate: Book['fx_rate']['rows'][number][] = [];
	const month_end_line: Book['month_end_line']['rows'][number][] = [];
	// Closing must read the whole book, never freeze a truncated page. Native run budgets fail the write atomically.
	yield* ctx.query({ drawdown: request.drawdown }, function* (batch) {
		drawdown.push(...batch);
	});
	yield* ctx.query({ facility: request.facility }, function* (batch) {
		facility.push(...batch);
	});
	yield* ctx.query({ fx_rate: request.fx_rate }, function* (batch) {
		fx_rate.push(...batch);
	});
	if (ids.length > 0) {
		yield* ctx.query({ month_end_line: request.month_end_line }, function* (batch) {
			month_end_line.push(...batch);
		});
	}
	return { drawdown, facility, fx_rate, month_end_line };
}
