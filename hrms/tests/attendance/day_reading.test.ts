// A roster day is read one way: the run's `attended` and the roster board call the same `dayReading` and the same
// `patternShiftId`, so the board shows what payroll will do. The figures are synthetic.
import assert from 'node:assert/strict';
import { describe, it } from '@effect/vitest';
import { Instant, PlainDate } from '@norbital-ai/fuselage';
import { attended, stretchOf } from '../../src/data/model/roster_entry/service/attendance.ts';
import { patternShiftId } from '../../src/data/model/roster_entry/service/time_evidence.ts';
import { idOf } from '../../src/lib/reads.ts';
import {
	buildDays,
	datesBetween,
	dayKey,
	describeDay,
	type ShiftRow
} from '../../src/lib/ui/roster/month_board.ts';

const PERSON = idOf('employee_profile', 'p1');
const STINT = idOf('employment', 'e1');
const DAY = idOf('shift_definition', 'day');
const REST = idOf('shift_definition', 'rest');
const shift = (id: typeof DAY, day_type: 'WORK' | 'REST'): ShiftRow => ({
	id,
	code: day_type === 'WORK' ? 'DAY' : 'REST',
	variant: {
		day_type,
		start_time: null,
		end_time: null,
		ends_next_day: false,
		breaks: [],
		untimed_hours: day_type === 'WORK' ? 8 : null
	}
});
const shifts = [shift(DAY, 'WORK'), shift(REST, 'REST')];
const clock = (day: string, from: string, to: string | null) => ({
	start: Instant.unsafe(`${day}T${from}:00Z`),
	end: to === null ? null : Instant.unsafe(`${day}T${to}:00Z`),
	break_minutes: null,
	breaks: null
});
const rostered = (
	day: string,
	shift_definition_id: typeof DAY | null,
	actual_worked_intervals: readonly ReturnType<typeof clock>[] | null
) => ({
	id: idOf('roster_entry', day),
	employment_id: STINT,
	work_date: PlainDate.unsafe(day),
	shift_definition_id,
	planned_overtime_intervals: null,
	actual_worked_intervals
});
const entries = [
	rostered('2026-03-02', DAY, null),
	rostered('2026-03-03', DAY, []),
	// a clock-in never clocked out
	rostered('2026-03-04', DAY, [clock('2026-03-04', '09:00', null)]),
	// half a day of leave, and no clock for the other half
	rostered('2026-03-05', DAY, null),
	// the person's own holiday, then someone else's
	rostered('2026-03-06', DAY, null),
	rostered('2026-03-09', DAY, null),
	// a roster day with no shift is a working day
	rostered('2026-03-10', null, null),
	rostered('2026-03-11', REST, null),
	rostered('2026-03-12', DAY, [
		clock('2026-03-12', '09:00', '13:00'),
		clock('2026-03-12', '14:00', null)
	]),
	{
		...rostered('2026-03-13', DAY, [clock('2026-03-13', '09:00', '17:00')]),
		planned_overtime_intervals: [
			{
				start: Instant.make('2026-03-13T17:00:00Z'),
				end: Instant.make('2026-03-13T18:00:00Z'),
				break_minutes: null,
				breaks: null
			}
		],
		findings: [{ code: 'roster.daily_hours', message: 'Daily limit crossed' }]
	}
];
const holiday = (day: string, employee: string) => ({
	date: PlainDate.unsafe(day),
	name: `Kept by ${employee}`,
	kind: 'PUBLIC_HOLIDAY',
	published_at: Instant.make('2026-01-01T00:00:00Z'),
	employee_id: idOf('employee_profile', employee)
});
const holidays = [holiday('2026-03-06', 'p1'), holiday('2026-03-09', 'p2')];
const stint = {
	id: STINT,
	employee_id: PERSON,
	effective_range: { from: '2026-03-01', to: null },
	terms: {}
};
/** The person's days as a run worked out on a day reads them. */
const daysRead = (today: string) =>
	attended(
		{
			employment: [stint],
			roster_entry: entries,
			shift_definition: shifts,
			holiday: holidays,
			leave_catalog_entry: [
				{
					employment_id: STINT,
					encashment: false,
					leave_catalog_entry_day: [{ incurred_on: '2026-03-05', part: 'AM' }]
				}
			]
		},
		[stint],
		{
			from: () => '2026-03-01',
			to: '2026-03-31',
			closes: '2026-03-31',
			employer: {},
			zone: 'UTC',
			today
		}
	).workDays.get(stretchOf(stint));
const board = (today: string, patterns: Parameters<typeof buildDays>[0]['patterns'] = []) =>
	buildDays({
		dates: datesBetween('2026-03-01', '2026-03-16'),
		today,
		people: [
			{
				id: PERSON,
				from: '2026-03-01',
				to: null,
				patternId: patterns[0]?.id ?? null,
				contracts: [{ id: STINT, from: '2026-03-01', to: null, patternId: patterns[0]?.id ?? null }]
			}
		],
		entries,
		shifts,
		patterns,
		holidays,
		leave: [
			{
				employment_id: STINT,
				employee: PERSON,
				days: [{ date: '2026-03-05', part: 'AM' }],
				catalog_code: 'AL'
			}
		]
	});

describe('one reading of a roster day', () => {
	it('the board marks absent exactly the days a run docks', () => {
		const paid = daysRead('2026-03-20');
		const docked = (paid ?? []).flatMap((day) => (day.day_type === 'ABS' ? [day.date] : []));
		assert.deepEqual(docked, [
			'2026-03-02',
			'2026-03-03',
			'2026-03-04',
			'2026-03-09',
			'2026-03-10'
		]);
		const days = board('2026-03-20');
		assert.deepEqual(
			entries.flatMap(({ work_date }) =>
				days.get(dayKey(PERSON, work_date))?.absent === true ? [work_date] : []
			),
			docked
		);
	});

	it('a day not over yet goes as planned: to its shift and its overtime, with leave and a holiday off', () => {
		assert.deepEqual(
			(daysRead('2026-03-04') ?? []).map((day) => [
				String(day.date).slice(-2),
				day.day_type,
				day.worked_hours,
				day.overtime_hours
			]),
			[
				['02', 'ABS', 0, 0],
				['03', 'ABS', 0, 0],
				['04', 'WORK', 8, 0],
				['05', 'WORK', 8, 0],
				['06', 'WORK', 0, 0],
				['09', 'WORK', 8, 0],
				['10', 'WORK', 0, 0],
				['11', 'REST', 0, 0],
				['12', 'WORK', 8, 0],
				['13', 'WORK', 9, 1]
			]
		);
	});

	it('half a day of leave is no absence, and a clock-in never clocked out is flagged', () => {
		const days = board('2026-03-20');
		const on = (date: string) => days.get(dayKey(PERSON, date)) ?? assert.fail(date);
		assert.equal(on('2026-03-05').leave?.label, 'AL AM');
		assert.equal(on('2026-03-05').absent, false);
		assert.equal(on('2026-03-06').holiday, 'Kept by p1');
		assert.equal(on('2026-03-09').holiday, null);

		const forgotten = on('2026-03-04');
		assert.equal(forgotten.unclosed, 'forgotten');
		assert.equal(forgotten.actualMinutes, 0);
		assert.match(
			describeDay(forgotten, 'Ana', 'UTC', (key) => key),
			/roster\.layer_clock_out_missing/
		);
		// the clock that was closed counts, the one left open does not
		assert.equal(on('2026-03-12').unclosed, 'forgotten');
		assert.equal(on('2026-03-12').absent, false);
		assert.equal(on('2026-03-12').actualMinutes, 240);
		assert.equal(on('2026-03-12').percent, 50);
		// a whole day against its shift and its planned overtime
		assert.equal(on('2026-03-13').shift, 'DAY');
		assert.equal(on('2026-03-13').plannedOvertimeMinutes, 60);
		assert.equal(on('2026-03-13').percent, 88);
		assert.deepEqual(on('2026-03-13').findings, ['Daily limit crossed']);

		// on the day itself the same clock is someone at work
		const working = board('2026-03-04').get(dayKey(PERSON, '2026-03-04')) ?? assert.fail();
		assert.equal(working.unclosed, 'open');
		assert.equal(working.absent, false);
		assert.equal(working.actualMinutes, null);
		assert.match(
			describeDay(working, 'Ana', 'UTC', (key) => key),
			/roster\.layer_clocked_open/
		);
	});

	it('a weekly pattern plans by weekday whatever its dates, and a rotation counts from its first day', () => {
		const days = {
			MONDAY: DAY,
			TUESDAY: DAY,
			WEDNESDAY: DAY,
			THURSDAY: DAY,
			FRIDAY: DAY,
			SATURDAY: REST,
			SUNDAY: REST
		};
		assert.equal(patternShiftId({ pattern: { days }, effective_range: null }, '2026-03-02'), DAY);
		assert.equal(
			patternShiftId({ pattern: { days }, effective_range: { from: '2026-03-02' } }, '2026-03-01'),
			REST
		);
		const cycle = [{ shift_definition_id: DAY }, { shift_definition_id: REST }, {}];
		const rotation = { pattern: { cycle }, effective_range: { from: '2026-03-02' } };
		assert.equal(patternShiftId(rotation, '2026-03-02'), DAY);
		assert.equal(patternShiftId(rotation, '2026-03-06'), REST);
		assert.equal(patternShiftId(rotation, '2026-03-04'), null);
		assert.equal(patternShiftId(rotation, '2026-02-28'), REST);
		assert.equal(patternShiftId({ pattern: { cycle }, effective_range: null }, '2026-03-02'), null);

		// the board draws a pattern with no dates on the days the roster leaves out
		const drawn = board('2026-03-20', [
			{
				id: idOf('shift_pattern', 'weekly'),
				effective_range: { from: PlainDate.make('2025-01-01'), to: null },
				pattern: { week_start: 'MONDAY', days, cycle: null }
			}
		]);
		assert.equal(drawn.get(dayKey(PERSON, '2026-03-07'))?.projectedShift, 'REST');
		assert.equal(drawn.get(dayKey(PERSON, '2026-03-16'))?.projectedShift, 'DAY');
		assert.equal(drawn.get(dayKey(PERSON, '2026-03-16'))?.plannedMinutes, 480);
	});
});
