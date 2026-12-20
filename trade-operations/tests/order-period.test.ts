import { PlainDate } from '@norbital-ai/fuselage';
import { expect, it } from '@effect/vitest';
import { periodRange, shiftPeriod, type OrderPeriod } from '../src/lib/order-period.js';

const today = PlainDate.make('2026-12-17');
const range = (span: OrderPeriod['span'], on: string | null = null) =>
	periodRange({ span, on }, today);

it('the sales list pages by the day, Monday week or month an order was created in', () => {
	expect(range('all')).toBeNull();
	expect(range('day')).toEqual({ from: '2026-12-17', until: '2026-12-18' });
	expect(range('week')).toEqual({ from: '2026-12-14', until: '2026-12-21' });
	expect(range('week', '2026-12-20')).toEqual({ from: '2026-12-14', until: '2026-12-21' });
	expect(range('month', '2026-12-31')).toEqual({ from: '2026-12-01', until: '2027-01-01' });
});

it('stepping a period lands on the one beside it, across months and years', () => {
	const step = (span: OrderPeriod['span'], on: string, by: -1 | 1) =>
		periodRange(shiftPeriod({ span, on }, today, by), today);
	expect(step('day', '2026-12-31', 1)).toEqual({ from: '2027-01-01', until: '2027-01-02' });
	expect(step('week', '2026-12-17', -1)).toEqual({ from: '2026-12-07', until: '2026-12-14' });
	expect(step('month', '2026-12-31', 1)).toEqual({ from: '2027-01-01', until: '2027-02-01' });
	expect(step('month', '2026-03-31', -1)).toEqual({ from: '2026-02-01', until: '2026-03-01' });
});

it('a range picked by hand holds both its days, and steps by its own length', () => {
	const period = { span: 'range', on: '2026-12-29', to: '2027-01-02' } as const;
	expect(periodRange(period, today)).toEqual({ from: '2026-12-29', until: '2027-01-03' });
	expect(shiftPeriod(period, today, 1)).toEqual({
		span: 'range',
		on: '2027-01-03',
		to: '2027-01-07'
	});
	expect(shiftPeriod(shiftPeriod(period, today, 1), today, -1)).toEqual(period);
});
