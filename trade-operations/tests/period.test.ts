import { PlainDate } from '@norbital-ai/fuselage';
import { expect, it } from '@effect/vitest';
import { Schema } from 'effect';
import { Period, periodRange, shiftPeriod } from '../src/lib/period.js';

const today = PlainDate.make('2026-12-17');
const range = (step: Period['step'], on: PlainDate | null = null) =>
	periodRange({ step, on }, today);

it('a list or report holds every day, or the day, Monday week, month or year of a day', () => {
	expect(range('all')).toBeNull();
	expect(range('day')).toEqual({ from: '2026-12-17', until: '2026-12-18' });
	expect(range('week')).toEqual({ from: '2026-12-14', until: '2026-12-21' });
	expect(range('week', PlainDate.make('2026-12-20'))).toEqual({
		from: '2026-12-14',
		until: '2026-12-21'
	});
	expect(range('month', PlainDate.make('2026-12-31'))).toEqual({
		from: '2026-12-01',
		until: '2027-01-01'
	});
	expect(range('year')).toEqual({ from: '2026-01-01', until: '2027-01-01' });
});

it('stepping a period lands on the one beside it, across months and leap years', () => {
	const step = (step: Period['step'], on: PlainDate, by: -1 | 1) =>
		periodRange(shiftPeriod({ step, on }, today, by), today);
	expect(step('day', PlainDate.make('2026-12-31'), 1)).toEqual({
		from: '2027-01-01',
		until: '2027-01-02'
	});
	expect(step('week', PlainDate.make('2026-12-17'), -1)).toEqual({
		from: '2026-12-07',
		until: '2026-12-14'
	});
	expect(step('month', PlainDate.make('2026-12-31'), 1)).toEqual({
		from: '2027-01-01',
		until: '2027-02-01'
	});
	expect(step('month', PlainDate.make('2026-03-31'), -1)).toEqual({
		from: '2026-02-01',
		until: '2026-03-01'
	});
	expect(step('year', PlainDate.make('2025-06-30'), -1)).toEqual({
		from: '2024-01-01',
		until: '2025-01-01'
	});
	expect(shiftPeriod({ step: 'all', on: null }, today, 1)).toEqual({ step: 'all', on: null });
});

it('a period of no day follows today until it is stepped from', () => {
	expect(shiftPeriod({ step: 'month', on: null }, today, -1)).toEqual({
		step: 'month',
		on: '2026-11-01'
	});
	expect(periodRange({ step: 'day', on: null }, PlainDate.make('2027-01-04'))).toEqual({
		from: '2027-01-04',
		until: '2027-01-05'
	});
});

it('a kept period is read back as it was, and a value of another shape is refused', () => {
	const read = Schema.decodeUnknownSync(Period);
	expect(read({ step: 'week', on: '2026-12-14' })).toEqual({ step: 'week', on: '2026-12-14' });
	expect(() => read({ span: 'all', on: null })).toThrow();
	expect(() => read({ step: 'month', on: '2026-13-01' })).toThrow();
});
