import type { AutomationCtx, Id, PlainDate, QueryRow, SyncCtx } from '@norbital-ai/fuselage';
import { monthEnd } from '../calculations/+service.ts';
import { monthEndLines, rateDates, ratesRead } from './+service.ts';

type QueryCtx = Pick<AutomationCtx | SyncCtx, 'query'>;

export function* closingBook(
	ctx: QueryCtx,
	month: PlainDate,
	ids: readonly Id<'month_end'>[] = []
) {
	const drawdown: QueryRow<'drawdown', 'month_end'>[] = [];
	const facility: QueryRow<'facility', 'terms'>[] = [];
	const month_end_line: QueryRow<'month_end_line', 'default', 'month_end'>[] = [];
	yield* ctx.query.drawdown(
		{ name: 'month_end', where: monthEndLines(month), limit: 500, as_of: 'approved' },
		function* (batch) {
			drawdown.push(...batch);
		}
	);
	yield* ctx.query.facility({ name: 'terms', limit: 500 }, function* (batch) {
		facility.push(...batch);
	});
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
