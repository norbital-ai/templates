// A holiday given only to those off on the date it replaces (`given_to: ONLY_IF_OFF_ON_REPLACED_DATE`) is not that
// person's holiday when they worked the replaced date: payroll reads the day as work (`holidaysForDay`), so the kiosk
// must let them clock in. Before, the kiosk read every published holiday as "not scheduled", and the day payroll owed as
// work was recorded as an absence.
import { describe, expect, it } from '@effect/vitest';
import {
	resolveKioskSchedule,
	type KioskHolidayRow,
	type KioskShiftDefinition,
	type KioskShiftPattern
} from '../../src/app/attendance/schedule.ts';

const work: KioskShiftDefinition = {
	id: 'shift_work',
	code: 'DAY',
	name: 'Day',
	variant: { day_type: 'WORK', start_time: '09:00', end_time: '18:00' }
};
const rest: KioskShiftDefinition = {
	id: 'shift_rest',
	code: 'REST',
	variant: { day_type: 'REST' }
};
const shiftsById = new Map([
	[work.id, work],
	[rest.id, rest]
]);
const week = (sunday: string): KioskShiftPattern => ({
	id: `week_${sunday}`,
	code: 'WEEK',
	pattern: {
		days: {
			MONDAY: work.id,
			TUESDAY: work.id,
			WEDNESDAY: work.id,
			THURSDAY: work.id,
			FRIDAY: work.id,
			SATURDAY: rest.id,
			SUNDAY: sunday
		}
	}
});
// Sunday 2026-12-06 falls on a public holiday; Monday 2026-12-07 replaces it for those off that Sunday
const replacing: KioskHolidayRow = {
	date: '2026-12-07',
	name: 'Replacement holiday',
	kind: 'PUBLIC_HOLIDAY',
	published_at: '2026-01-01T00:00:00Z',
	replaces: '2026-12-06',
	given_to: 'ONLY_IF_OFF_ON_REPLACED_DATE'
};
const monday = (
	pattern: KioskShiftPattern,
	replacedRoster: Parameters<typeof resolveKioskSchedule>[0]['replacedRoster']
) =>
	resolveKioskSchedule({
		workDate: '2026-12-07',
		nowMs: Date.parse('2026-12-07T01:00:00Z'),
		employeeId: 'person_1',
		todayRoster: null,
		yesterdayRoster: null,
		replacedRoster,
		contractTerms: [{ effective_from: '2026-01-01', shift_pattern_id: pattern.id }],
		patternsById: new Map([[pattern.id, pattern]]),
		shiftsById,
		holidays: [replacing],
		leaves: []
	});

describe('the kiosk on a replacement holiday', () => {
	it('lets a person whose pattern worked the replaced date clock in', () => {
		expect(monday(week(work.id), [])).toMatchObject({ _tag: 'scheduled', source: 'shift_pattern' });
	});

	it('lets a person rostered to work the replaced date clock in, whatever their pattern says', () => {
		expect(
			monday(week(rest.id), [
				{ id: 'roster_sunday', revision: 1, work_date: '2026-12-06', shift_definition_id: work.id }
			])
		).toMatchObject({ _tag: 'scheduled', source: 'shift_pattern' });
	});

	it('keeps the holiday for a person who was off on the replaced date', () => {
		expect(monday(week(rest.id), [])).toMatchObject({
			_tag: 'not_scheduled',
			reason: 'public_holiday',
			detail: 'Replacement holiday'
		});
	});

	it('keeps a holiday given to everyone, worked replaced date or not', () => {
		const everyone = resolveKioskSchedule({
			workDate: '2026-12-07',
			nowMs: Date.parse('2026-12-07T01:00:00Z'),
			employeeId: 'person_1',
			todayRoster: null,
			yesterdayRoster: null,
			replacedRoster: [],
			contractTerms: [{ effective_from: '2026-01-01', shift_pattern_id: week(work.id).id }],
			patternsById: new Map([[week(work.id).id, week(work.id)]]),
			shiftsById,
			holidays: [{ ...replacing, given_to: 'EVERYONE' }],
			leaves: []
		});
		expect(everyone).toMatchObject({ _tag: 'not_scheduled', reason: 'public_holiday' });
	});
});
