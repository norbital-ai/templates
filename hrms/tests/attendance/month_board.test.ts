import assert from 'node:assert/strict';
import { describe, it } from '@effect/vitest';
import { PlainDate, type PlainTime } from '@norbital-ai/fuselage';
import { Schema } from 'effect';
import { idOf } from '../../src/lib/reads.ts';
import {
	briefDayLabel,
	buildDays,
	clockStampOf,
	createBoardIndex,
	datesBetween,
	dayKey,
	describeDay,
	hoursLabel,
	shiftMinutes,
	type PatternRow,
	type ShiftRow
} from '../../src/lib/ui/roster/month_board.ts';

const time = Schema.decodeUnknownSync(
	Schema.declare<PlainTime>((value): value is PlainTime => typeof value === 'string')
);
const shift = (
	id: string,
	start: string,
	end: string,
	breaks: readonly (readonly [string, string, boolean])[] = []
): ShiftRow => ({
	id: idOf('shift_definition', id),
	code: id.toUpperCase(),
	variant: {
		day_type: 'WORK',
		start_time: time(start),
		end_time: time(end),
		ends_next_day: end < start,
		breaks: breaks.map(([from, to, paid]) => ({
			start_time: time(from),
			end_time: time(to),
			paid
		})),
		untimed_hours: null
	}
});
const dayShift = shift('day', '09:00', '17:00', [['12:00', '13:00', false]]);
const nightShift = shift('night', '22:00', '06:00');

const pattern: PatternRow = {
	id: idOf('shift_pattern', 'cycle'),
	effective_range: { from: PlainDate.make('2026-03-02'), to: null },
	pattern: {
		week_start: 'MONDAY',
		days: {
			MONDAY: dayShift.id,
			TUESDAY: nightShift.id,
			WEDNESDAY: dayShift.id,
			THURSDAY: nightShift.id,
			FRIDAY: dayShift.id,
			SATURDAY: nightShift.id,
			SUNDAY: nightShift.id
		},
		cycle: null
	}
};

describe('month board', () => {
	it('lists each calendar day of the period', () => {
		assert.deepEqual(datesBetween('2026-03-30', '2026-04-02'), [
			'2026-03-30',
			'2026-03-31',
			'2026-04-01',
			'2026-04-02'
		]);
	});

	it('nets the unpaid break from a shift', () => {
		assert.equal(shiftMinutes(dayShift), 420);
		assert.equal(shiftMinutes(nightShift), 480);
	});

	it('counts overlapping unpaid breaks across midnight once, within the shift', () => {
		assert.equal(
			shiftMinutes(
				shift('night', '22:00', '06:00', [
					['00:15', '00:45', false],
					['23:30', '00:30', false],
					['05:45', '06:15', false],
					['01:30', '01:45', true]
				])
			),
			390
		);
	});
	it('reads each day from the contract valid on it, and crosses the days after the last', () => {
		const days = buildDays({
			dates: datesBetween('2026-03-02', '2026-03-05'),
			today: '2026-03-06',
			people: [
				{
					id: 'person',
					employee: 'person',
					from: '2026-03-03',
					to: '2026-03-04',
					patternId: 'cycle',
					contracts: [
						{ id: 'first', from: '2026-01-01', to: '2026-03-02', patternId: 'cycle' },
						{ id: 'next', from: '2026-03-03', to: '2026-03-04', patternId: 'cycle' }
					]
				}
			],
			entries: [],
			shifts: [dayShift, nightShift],
			patterns: [pattern],
			holidays: [],
			leave: [
				{
					employment_id: 'next',
					employee: 'person',
					days: [{ date: '2026-03-02', part: 'AM' }],
					catalog_code: 'AL'
				}
			]
		});
		const day = (date: string) => days.get(dayKey('person', date));
		assert.equal(day('2026-03-02')?.employmentId, 'first');
		assert.equal(day('2026-03-02')?.projectedShift, 'DAY');
		assert.equal(day('2026-03-03')?.employmentId, 'next');
		assert.equal(day('2026-03-03')?.projectedShift, 'NIGHT');
		// a pattern switch is no departure; leave follows the person across contracts
		assert.equal(day('2026-03-03')?.left, null);
		assert.equal(day('2026-03-02')?.leave?.label, 'AL AM');
		assert.equal(day('2026-03-05')?.employed, false);
		assert.equal(day('2026-03-05')?.left, '2026-03-04');
		assert.equal(day('2026-03-05')?.gone, true);
		assert.equal(day('2026-03-05')?.projectedShift, null);
	});

	it('says leaving until the last day has passed, then left', () => {
		const label = (today: string) => {
			const days = buildDays({
				dates: ['2026-03-05'],
				today,
				people: [{ id: 'c', from: '2026-01-01', to: '2026-03-04', patternId: null }],
				entries: [],
				shifts: [],
				patterns: [],
				holidays: [],
				leave: []
			});
			const day = days.get(dayKey('c', '2026-03-05'));
			assert.ok(day);
			return describeDay(day, 'Ana', 'UTC', (key) => key);
		};
		assert.equal(label('2026-03-04'), 'Ana · roster.leaving_on');
		assert.equal(label('2026-03-05'), 'Ana · roster.left_on');
	});

	it('marks no one as left while a contract stays open', () => {
		const days = buildDays({
			dates: ['2026-03-02'],
			today: '2026-03-03',
			people: [{ id: 'c', from: '2026-03-05', to: null, patternId: null }],
			entries: [],
			shifts: [],
			patterns: [],
			holidays: [],
			leave: []
		});
		assert.equal(days.get(dayKey('c', '2026-03-02'))?.employed, false);
		assert.equal(days.get(dayKey('c', '2026-03-02'))?.left, null);
	});

	it('labels hours without inventing precision', () => {
		assert.equal(hoursLabel(510), '8.5h');
	});

	it('lazily builds and caches identical days through createBoardIndex and formats stamps/brief labels consistently', () => {
		const person = { id: 'contract-1', from: '2026-03-01', to: null, patternId: 'cycle' };
		const input = {
			dates: datesBetween('2026-03-02', '2026-03-04'),
			today: '2026-03-05',
			entries: [],
			shifts: [dayShift, nightShift],
			patterns: [pattern],
			holidays: [],
			leave: []
		};
		const index = createBoardIndex(input);
		const eager = buildDays({ ...input, people: [person] });
		const first = index.day(person, '2026-03-03');
		const second = index.day(person, '2026-03-03');
		assert.strictEqual(first, second, 'memoizes computed Day per cell');
		assert.deepEqual(first, eager.get(dayKey('contract-1', '2026-03-03')));
		assert.equal(briefDayLabel(first, 'Ana · 2026-03-03'), 'Ana · 2026-03-03 · NIGHT');
		assert.equal(
			clockStampOf('2026-03-03T09:00:00Z', 'UTC'),
			clockStampOf('2026-03-03T09:00:00Z', 'UTC')
		);
	});
});
