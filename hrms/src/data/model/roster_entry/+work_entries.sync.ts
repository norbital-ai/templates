import { Effect } from 'effect';
import { sync } from '@norbital-ai/fuselage';
import { refuseRepeats, sheetStints, stintOn } from '../../../lib/workbook_rows.js';
import {
	changedDays,
	clockText,
	intervalOf,
	ROSTER_CONTEXT,
	rosterZone
} from './service/roster_workbook.js';

/**
 * The work entries sheet of the board's company: a person-day's clock in and clock out. An import sets the clocks a row
 * states and leaves the day's plan alone; Export writes the days the board's period holds.
 */
export default sync('roster_entry', 'work_entries', {
	with: 'file',
	schema: {
		employee_number: { kind: 'text' },
		work_date: { kind: 'date' },
		clock_in: { kind: 'text', optional: true },
		clock_out: { kind: 'text', optional: true }
	},
	context: ROSTER_CONTEXT,
	read: function* ({ records, context }, ctx) {
		const [stints, zone] = yield* Effect.all(
			[
				sheetStints(ctx, context.entity_id, records, context.schedule === true),
				rosterZone(ctx, context)
			],
			{ concurrency: 'unbounded' }
		);
		const days = [];
		for (const [index, record] of records.entries()) {
			const { $at, work_date } = record;
			const worked = yield* intervalOf(
				ctx,
				{ index, $at, day: work_date },
				[
					['clock_in', record.clock_in],
					['clock_out', record.clock_out]
				],
				zone
			);
			// a row with no clock changes nothing
			if (worked === null) continue;
			days.push({
				$at,
				index,
				employment_id: yield* stintOn(ctx, stints, record, index, work_date),
				work_date,
				worked
			});
		}
		yield* refuseRepeats(ctx, days, new Set(), (day) => `${day.employment_id} ${day.work_date}`);
		// a person clocks in after the day before has clocked out
		for (const own of Map.groupBy(days, (day) => day.employment_id).values()) {
			const inOrder = own.toSorted((left, right) => left.work_date.localeCompare(right.work_date));
			for (const [at, day] of inOrder.entries()) {
				const before = inOrder[at - 1];
				if (before !== undefined && Date.parse(day.worked.start) < Date.parse(before.worked.end))
					return yield* ctx.refuse('errors.import_clock_overlap', {
						row: day.index,
						field: 'clock_in',
						values: { row: day.$at, day: before.work_date }
					});
			}
		}
		return {
			rows: yield* changedDays(
				ctx,
				context,
				days.map(({ $at, employment_id, work_date, worked }) => ({
					$at,
					employment_id,
					work_date,
					actual_worked_intervals: [worked]
				}))
			)
		};
	},
	write: function* ({ context, emit }, ctx) {
		const clock = clockText(yield* rosterZone(ctx, context));
		yield* ctx.query(
			{
				roster_entry: {
					...(context.schedule === true ? { output: 'schedule' as const } : {}),
					where: {
						employment_id: { is: { entity_id: { eq: context.entity_id } } },
						work_date: { gte: context.from, lte: context.to }
					},
					fields: ['work_date', 'actual_worked_intervals'],
					employment_id: { fields: ['employee_number'] }
				}
			},
			function* (batch) {
				// a day is read through its stint: none without one
				yield* emit(
					batch.flatMap(({ employment_id, work_date, actual_worked_intervals }) => {
						const [worked] = actual_worked_intervals ?? [];
						return employment_id === null
							? []
							: [
									{
										employee_number: employment_id.employee_number,
										work_date,
										clock_in: clock(worked?.start, work_date),
										clock_out: clock(worked?.end, work_date)
									}
								];
					})
				);
			}
		);
		// every row went out as it was read
		return [];
	}
});
