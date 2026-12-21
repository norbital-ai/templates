// A pay schedule, for any frequency, cut-off and month: a month's cycles hold each of its days once, a cycle pays on a
// working day, and the attendance each on-cycle run pays follows the last one's without a gap or a day paid twice. What
// makes a late no-pay day or a fixed clock-in land in exactly one run, for every cut-off the cut-off chaos through the
// engine (`tests/calculation/post_cutoff_unpaid_leave.test.ts`) takes one of.
import assert from 'node:assert/strict';
import { describe, it } from '@effect/vitest';
import { Arbitrary, DateTime, Schema } from 'effect';
import {
	attendanceOf,
	cycleOf,
	cycleOn,
	cyclesIn,
	payDateOf
} from '../../src/data/model/payroll_run/service/pay_cycle.ts';
import { addDays, daysIn } from '../../src/lib/foundation.ts';

const RUNS = { arbitrary: { runs: 500 } };
const between = (minimum: number, maximum: number) =>
	Arbitrary.schema(Schema.Int.check(Schema.isBetween({ minimum, maximum })));
const monthAfter = (ym: string, months: number) =>
	DateTime.formatIsoDate(DateTime.add(DateTime.makeUnsafe(`${ym}-01`), { months })).slice(0, 7);
/** One of the months from January 2020 on. */
const month = Arbitrary.map(between(0, 180), (n) => monthAfter('2020-01', n));
const frequency = Arbitrary.schema(
	Schema.Literals(['MONTHLY', 'INTEGER_MONTHS', 'SEMI_MONTHLY', 'TEN_DAY'])
);
const weekday = (day: string) => DateTime.getPartUtc(DateTime.makeUnsafe(day), 'weekDay');

describe('a month’s pay cycles, for any frequency', () => {
	it.prop(
		'hold each of its days once, in order, and each day finds the cycle that holds it',
		{ frequency, month },
		({ frequency, month }) => {
			const schedule = { frequency };
			const cycles = cyclesIn(schedule, month);
			assert.deepEqual(
				cycles.flatMap((cycle) => daysIn(cycle.from, cycle.to)),
				daysIn(
					`${month}-01`,
					DateTime.formatIsoDate(DateTime.endOf(DateTime.makeUnsafe(`${month}-01`), 'month'))
				)
			);
			for (const cycle of cycles) {
				assert.deepEqual(cycleOf(schedule, cycle.key), cycle);
				assert.deepEqual(cycleOn(schedule, cycle.from), cycle);
				assert.deepEqual(cycleOn(schedule, cycle.to), cycle);
			}
		},
		RUNS
	);
	it.prop(
		'pay on a working day near the day the schedule names',
		{
			frequency,
			month,
			pay_days: Arbitrary.array(between(1, 31), { minLength: 1, maxLength: 3 }),
			business_day: Arbitrary.schema(Schema.Literals(['NONE', 'PREVIOUS', 'NEXT'])),
			// a week has a working day: at most two non-working weekdays
			non_working_weekdays: Arbitrary.array(between(0, 6), { maxLength: 2 })
		},
		({ frequency, month, pay_days, business_day, non_working_weekdays }) => {
			const schedule = { frequency, pay_days, business_day, non_working_weekdays };
			for (const cycle of cyclesIn(schedule, month)) {
				const paid = payDateOf(schedule, cycle.key);
				assert.ok(paid !== undefined, cycle.key);
				if (business_day !== 'NONE') assert.ok(!non_working_weekdays.includes(weekday(paid)), paid);
				else assert.equal(paid.slice(0, 7), month);
				const span = Math.abs(Date.parse(paid) - Date.parse(`${month}-15`)) / 86_400_000;
				assert.ok(span <= 16 + 2, `${paid} for ${cycle.key}`);
			}
		},
		RUNS
	);
	it('has none when every weekday is non-working and the pay day moves off them', () => {
		for (const business_day of ['PREVIOUS', 'NEXT'])
			assert.equal(
				payDateOf(
					{
						frequency: 'MONTHLY',
						pay_days: [25],
						business_day,
						non_working_weekdays: [0, 1, 2, 3, 4, 5, 6]
					},
					'2026-05'
				),
				undefined
			);
	});
});

describe('the attendance on-cycle runs pay, for any cut-off', () => {
	it('of a ten-day schedule with a cut-off: each cycle attends the ten days before it', () => {
		const schedule = { frequency: 'TEN_DAY', pay_cutoff_day: 21 };
		assert.deepEqual(
			cyclesIn(schedule, '2026-05').map((cycle) => attendanceOf(schedule, cycle)),
			[
				{ from: '2026-04-21', to: '2026-04-30' },
				{ from: '2026-05-01', to: '2026-05-10' },
				{ from: '2026-05-11', to: '2026-05-20' }
			]
		);
	});
	it.prop(
		'follows the last run’s attendance without a gap or a day attended twice',
		{
			frequency,
			pay_cutoff_day: between(1, 28),
			month,
			months: between(1, 14)
		},
		({ frequency, pay_cutoff_day, month, months }) => {
			const schedule = { frequency, pay_cutoff_day };
			const cycles = Array.from({ length: months + 1 }, (_, n) => monthAfter(month, n)).flatMap(
				(ym) => cyclesIn(schedule, ym)
			);
			const attended = cycles.map((cycle) => attendanceOf(schedule, cycle));
			for (const [index, window] of attended.entries()) {
				const cycle = cycles[index];
				assert.ok(cycle !== undefined && window.from <= window.to, JSON.stringify(window));
				// a cut-off of 1 attends the salary days; a later one, days that all lie before the cycle pays
				if (pay_cutoff_day === 1)
					assert.deepEqual([window.from, window.to], [cycle.from, cycle.to]);
				else assert.ok(window.to < cycle.to, `${window.to} not before ${cycle.to}`);
				const next = attended[index + 1];
				if (next !== undefined) assert.equal(next.from, addDays(window.to, 1));
			}
		},
		RUNS
	);
});
