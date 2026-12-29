import { Effect } from 'effect';
import { sync, type Row } from '@norbital-ai/fuselage';
import {
	codeNamed,
	refuseRepeats,
	sheetStints,
	stintOn
} from '../../../service/workbook_rows/io.js';
import {
	changedDays,
	clockText,
	intervalOf,
	ROSTER_CONTEXT,
	rosterZone
} from './service/roster_workbook.js';

/**
 * The plan sheet of the board's company: a person-day's shift, planned overtime, whether it is taken as time off, and
 * the day's signed consent. An import sets what a row states and leaves the day's clocks alone; Export writes the days
 * the board's period holds.
 */
type PlannedDay = Pick<
	Row<'roster_entry'>,
	'work_date' | 'planned_overtime_intervals' | 'overtime_as_time_off'
> & {
	readonly consent?: Row<'roster_entry'>['consent'];
	readonly employment_id: Pick<Row<'employment'>, 'employee_number'> | null;
	readonly shift_definition_id: Pick<Row<'shift_definition'>, 'code'> | null;
};
export default sync('roster_entry', 'plan', {
	with: 'file',
	schema: {
		employee_number: { kind: 'text' },
		work_date: { kind: 'date' },
		shift_code: { kind: 'text', optional: true },
		planned_ot_start: { kind: 'text', optional: true },
		planned_ot_end: { kind: 'text', optional: true },
		ot_as_time_off: { kind: 'bool', optional: true },
		consent_night_work: { kind: 'bool', optional: true },
		consent_overtime: { kind: 'bool', optional: true },
		consent_reference: { kind: 'text', optional: true }
	},
	context: ROSTER_CONTEXT,
	read: function* ({ records, context }, ctx) {
		const [stints, zone, shift_definition] = yield* Effect.all(
			[
				sheetStints(ctx, context.entity_id, records),
				rosterZone(ctx, context),
				ctx.query.shift_definition({
					name: 'kiosk',
					where: { entity_id: { eq: context.entity_id } },
					limit: 10000
				})
			],
			{ concurrency: 'unbounded' }
		);
		const days = [];
		for (const [index, record] of records.entries()) {
			const { $at, work_date, shift_code, ot_as_time_off, consent_reference } = record;
			const consents = record.consent_night_work != null || record.consent_overtime != null;
			// a row with nothing past the person and the day changes nothing
			if (
				shift_code == null &&
				record.planned_ot_start == null &&
				record.planned_ot_end == null &&
				ot_as_time_off == null &&
				consent_reference == null &&
				!consents
			)
				continue;
			const employment_id = yield* stintOn(ctx, stints, record, index, work_date);
			const inEffect = shift_definition.rows.filter(
				({ effective_range: { from, to } }) => from <= work_date && (to == null || work_date <= to)
			);
			const named =
				shift_code == null
					? undefined
					: codeNamed(
							inEffect.map(({ code }) => code),
							shift_code
						);
			const shift = inEffect.find(({ code }) => code === named);
			if (shift_code != null && shift === undefined)
				return yield* ctx.refuse('errors.import_shift_unknown', {
					row: index,
					field: 'shift_code',
					values: { code: shift_code, day: work_date }
				});
			if (consent_reference == null && consents)
				return yield* ctx.refuse('errors.import_consent_reference', {
					row: index,
					field: 'consent_reference'
				});
			const { start_time, end_time, ends_next_day } = shift?.variant ?? {};
			const overtime = yield* intervalOf(
				ctx,
				{ index, $at, day: work_date },
				[
					['planned_ot_start', record.planned_ot_start],
					['planned_ot_end', record.planned_ot_end]
				],
				zone,
				start_time == null || end_time == null
					? null
					: { start_time, end_time, ends_next_day: ends_next_day === true }
			);
			days.push({
				$at,
				employment_id,
				work_date,
				...(shift === undefined ? {} : { shift_definition_id: shift.id }),
				planned_overtime_intervals: overtime === null ? null : [overtime],
				// a blank leaves the mark as it stands
				...(ot_as_time_off == null ? {} : { overtime_as_time_off: ot_as_time_off }),
				...(consent_reference == null
					? {}
					: {
							consent: {
								night_work: record.consent_night_work ?? false,
								overtime: record.consent_overtime ?? false,
								reference: consent_reference
							}
						})
			});
		}
		yield* refuseRepeats(ctx, days, new Set(), (day) => `${day.employment_id} ${day.work_date}`);
		return { rows: yield* changedDays(ctx, context, days) };
	},
	write: function* ({ context, emit }, ctx) {
		const clock = clockText(yield* rosterZone(ctx, context));
		const where = {
			employment_id: { is: { entity_id: { eq: context.entity_id } } },
			work_date: { gte: context.from, lte: context.to }
		};
		const put = function* (batch: readonly PlannedDay[]) {
			// a day is read through its stint: none without one
			yield* emit(
				batch.flatMap(({ employment_id: stint, consent, ...day }) => {
					const [planned] = day.planned_overtime_intervals ?? [];
					return stint === null
						? []
						: [
								{
									employee_number: stint.employee_number,
									work_date: day.work_date,
									shift_code: day.shift_definition_id?.code ?? null,
									planned_ot_start: clock(planned?.start, day.work_date),
									planned_ot_end: clock(planned?.end, day.work_date),
									// a blank leaves the mark as it stands: `no` takes it off
									...(day.overtime_as_time_off ? { ot_as_time_off: true } : {}),
									...(consent == null
										? {}
										: {
												consent_night_work: consent.night_work,
												consent_overtime: consent.overtime,
												consent_reference: consent.reference
											})
								}
							];
				})
			);
		};
		// a team leader's days come without their consent
		if (context.schedule === true)
			yield* ctx.query.roster_entry(
				{
					name: 'schedule',
					where,
					omit: [
						'actual_worked_intervals',
						'employment_id.employee_id',
						'employment_id.effective_range',
						'shift_definition_id.name',
						'shift_definition_id.effective_range',
						'shift_definition_id.variant'
					]
				},
				put
			);
		else yield* ctx.query.roster_entry({ name: 'plan', where }, put);
		// every row went out as it was read
		return [];
	}
});
