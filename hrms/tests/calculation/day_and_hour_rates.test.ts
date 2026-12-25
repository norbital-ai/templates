// The engine works out the day and hour rates once per run from the jurisdiction's `conversions`: an allowance the row
// declares `include_in_rate` is wage the rate divides, and a FIXED hour basis divides the month by its own hours. The
// test rule set is the fixture, its conversions varied; expected figures come from the test's inputs and the row's own
// lookup.
import assert from 'node:assert/strict';
import { describe, it } from '@effect/vitest';
import { Effect, Schema } from 'effect';
import { payBasis } from '../../src/data/model/payroll_run/service/rates.ts';
import { books } from '../books.ts';
import { payslipInput } from './kit.ts';
import { ownLines, run } from '../pay_kit.ts';
import {
	EMPLOYMENT,
	WORK,
	lawAt,
	lawWith,
	nearestCent as cents,
	pack,
	packTerms,
	uuid,
	Company
} from '../kit.ts';

describe('the day rate', () => {
	it('carries an allowance in the rate, and none outside it', () => {
		const { settings } = lawAt('MY', '2026-07-08');
		const coverage = { from: '2026-06-01', to: '2026-06-30' };
		const rate = (amount: number, allowances: Readonly<Record<string, { amount: number }>>) =>
			payBasis(
				payslipInput({
					run: { kind: 'ON_CYCLE', pay_date: '2026-06-25', salary_coverage: coverage },
					settings,
					subtotals: [],
					allowance: [
						{ code: 'FIXED', lookup: {}, include_in_rate: true },
						{ code: 'TIPS', lookup: {}, include_in_rate: false }
					],
					employee: {},
					employment: {
						id: 'stint',
						effective_range: { from: '2020-01-01', to: null },
						service_started_on: '2020-01-01',
						terms: {
							rate: { amount, unit: 'MONTHLY' },
							normal_hours_per_day: 8,
							normal_hours_per_week: 40,
							normal_days_per_week: 5,
							allowances
						}
					},
					employer: { payment_schedule: { frequency: 'MONTHLY', non_working_weekdays: [0, 6] } },
					balance: { account: {}, used: () => 0 }
				}),
				coverage
			).day_rate;
		const both = rate(2600, { FIXED: { amount: 260 }, TIPS: { amount: 100 } });
		// the one in the rate is wage like the salary; the one outside changes nothing
		assert.equal(both, rate(2600 + 260, {}));
		assert.ok(both > rate(2600, { TIPS: { amount: 100 } }));
		assert.equal(rate(2600, { TIPS: { amount: 100 } }), rate(2600, {}));
	});
});

describe('the hour rate', () => {
	it.live('a conversion reading the monthly wage uses the wage of the day worked', () => {
		const base = pack(
			'MY',
			'Asia/Kuala_Lumpur',
			packTerms(3000, 'MANUAL_LABOUR'),
			{},
			[
				{ date: '2025-12-22', shift: WORK, hours: 10, overtime: 2 },
				{ date: '2026-01-05', shift: WORK, hours: 10, overtime: 2 }
			],
			[]
		);
		const seed = lawWith(
			{
				...base,
				pay_group: (base.pay_group ?? []).map((row) => ({
					...row,
					payment_schedule: {
						frequency: 'MONTHLY',
						business_day: 'PREVIOUS',
						non_working_weekdays: [0, 6],
						pay_cutoff_day: 21,
						pay_days: [25]
					}
				})),
				contract_terms: [
					...(base.contract_terms ?? []),
					{
						id: uuid(99),
						employment_id: EMPLOYMENT,
						effective_from: '2026-01-01',
						rate: { amount: 6000, unit: 'MONTHLY' }
					}
				]
			},
			{
				overtime_catalog: {
					OVERTIME: {
						conversion:
							'return sum(ctx.work.days.map((day) => day.overtime_hours)) * ctx.month_wage / 173;'
					}
				}
			}
		);
		return Effect.gen(function* () {
			const t = yield* Company;
			yield* run(t, '2026-01');
			assert.equal(
				(yield* ownLines(t, '2026-01'))['OVERTIME/EMPLOYEE'],
				Number(((2 * 3000 + 2 * 6000) / 173).toFixed(2))
			);
		}).pipe(Effect.provide(books({ seed, now: '2026-01-25T02:00:00.000Z' })));
	});

	it.live.each([
		['its hours', 173, 173],
		[
			'the hours its formula gives the person',
			'return ctx.subject.employment.terms.normal_hours_per_week * 4;',
			160
		]
	] as const)(
		'on a FIXED basis is the month over %s, priced by the overtime row',
		([, stated, HOURS]) => {
			const SALARY = 1927;
			const base = pack(
				'MY',
				'Asia/Kuala_Lumpur',
				packTerms(SALARY, 'MANUAL_LABOUR'),
				{},
				[{ date: '2026-02-02', shift: WORK, hours: 10, overtime: 2 }],
				[]
			);
			const seed = lawWith(base, { conversions: { hour: { basis: 'FIXED', hours: stated } } });
			const { standard_premium } = Schema.decodeUnknownSync(
				Schema.Struct({ standard_premium: Schema.Number })
			)(
				lawAt('MY', '2026-02-25').rows.overtime_catalog.find((row) => row.code === 'OVERTIME')
					?.lookup
			);
			return Effect.gen(function* () {
				const t = yield* Company;
				yield* run(t, '2026-02');
				// the hour to the cent, its premium to the cent, then the two hours
				assert.equal(
					(yield* ownLines(t, '2026-02'))['OVERTIME/EMPLOYEE'],
					cents(2 * cents(standard_premium * cents(SALARY / HOURS)))
				);
			}).pipe(Effect.provide(books({ seed, now: '2026-02-20T02:00:00.000Z' })));
		}
	);
});
