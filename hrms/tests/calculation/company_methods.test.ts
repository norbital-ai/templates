// An employer's own pay method stands only where it pays at least the law. Test-owned formulas, a synthetic
// employee and a month, end to end through `payroll_run.create`: each method is judged against the same run without it,
// with an explicit hourly floor.
import assert from 'node:assert/strict';
import { describe, it } from '@effect/vitest';
import { TestWorkspace } from '@norbital-ai/fuselage-cli/test';
import { Effect, Schema } from 'effect';
import type { JsonObject } from '../../src/lib/contracts.ts';
import { PayslipBreakdown } from '../../src/data/model/payroll_run/service/payslip_breakdown.ts';
import { idOf } from '../../src/lib/reads.ts';
import { ownLines, pay, run } from '../pay_kit.ts';
import {
	ENTITY,
	REST,
	WORK,
	leaveCreate,
	pack as basePack,
	lawWith,
	uuid,
	wholeDays,
	workspace,
	storedQuery,
	ledgerWhole,
	packTerms
} from '../kit.ts';

// Each method uses the same real payroll engine. The small formulas make the employer input observable.
const premium = (description: string, conversion: string) => ({
	description,
	conversion,
	lookup: {},
	subtotal: 'ORDINARY_WAGES',
	direction: 'ADD'
});
const pack = (...args: Parameters<typeof basePack>) => {
	const base = basePack(...args);
	switch (args[0]) {
		case 'ZO':
			return lawWith(base, {
				conversions: { day: { basis: 'FIXED', days: 26 } },
				overtime_catalog: {
					HOLIDAY_WORK: premium(
						'Holiday floor',
						`return sum(ctx.work.days.map(day =>
						day.holiday_kind && day.worked_hours > 0 ? 2 * Math.max(ctx.month_wage / 26, Math.floor(day.clocked_shift_hours * 2) / 2 * ctx.hour_rate) : 0));`
					),
					REST_DAY_OVERTIME: premium(
						'Extra rest hours',
						`return sum(ctx.work.days.map(day =>
						day.day_type === 'REST' ? Math.max(0, day.worked_hours - 8) * ctx.hour_rate : 0));`
					),
					REST_DAY_WORK: premium(
						'Rest shift with a half-day minimum',
						`const multiple = Number(get(ctx.subject.employer, 'pay_methods.rest_day_hourly_multiplier', 0));
						return sum(ctx.work.days.map(day => day.day_type === 'REST' && day.worked_hours > 0
							? Math.max(ctx.day_rate / 2, day.worked_hours * multiple * ctx.hour_rate) : 0));`
					)
				}
			});
		case 'ZN': {
			const installment = (
				rate: number
			) => `if (get(ctx.subject.employer, 'pay_methods.contribution_split', '') !== 'FIRST_RUN') return ctx.subtotals.ORDINARY_WAGES * ${rate};
				if (ctx.run.salary_coverage.from.slice(-2) === '01') return ctx.month_wage * ${rate};
				return (ctx.subtotals.ORDINARY_WAGES - ctx.month_wage) * ${rate};`;
			return lawWith(base, {
				overtime_catalog: {
					NIGHT_PREMIUM: premium(
						'Night shift premium',
						`const method = get(ctx.subject.employer, 'pay_methods.night_differential_basis', '');
						return sum(ctx.work.days.map(day => {
							if (!day.worked) return 0;
							const minimum = day.worked_hours * (day.holiday_kind ? 1.2 : 0.8);
							const hours = method === 'WHOLE_NIGHT' ? 12 : method === 'CLOCK_SPAN' ? day.clocked_shift_hours : 0;
							return Math.max(minimum, hours);
						}));`
					)
				},
				statutory_contribution_catalog: {
					FUND: {
						lookup: { below_zero: 'REFUND' },
						employee_amount: installment(0.046),
						employer_amount: installment(0.068)
					},
					TAX: {
						employee_amount: `const meal = Number(get(ctx.subject.employment, 'terms.allowances.meal.amount', 0));
						return get(ctx.subject.employer, 'pay_methods.benefit_exclusion', '') === 'EXCESS_TAXED'
							? Math.max(0, meal - 1950) * 0.09 : 0;`
					}
				}
			});
		}
		default: {
			const bill = (amount: number) => `const month = ctx.as_of.slice(0, 7);
				if (get(ctx.subject.employer, 'pay_methods.health_billing', '') !== 'ARREARS') return ${amount};
				const stint = ctx.subject.employment.effective_range;
				if (stint.from.slice(0, 7) === month) return 0;
				return ${amount} * (stint.to && stint.to.slice(0, 7) === month ? 2 : 1);`;
			return lawWith(base, {
				statutory_contribution_catalog: {
					FUND: { employee_amount: bill(31), employer_amount: bill(43) }
				}
			});
		}
	}
};
type Seed = ReturnType<typeof pack>;
const slip = (seed: Seed, period: string, now: string) =>
	Effect.gen(function* () {
		const t = yield* TestWorkspace;
		yield* run(t, period);
		const payslip = (yield* storedQuery(t, { payslip: { limit: 1 } })).payslip.rows[0];
		assert.ok(payslip !== undefined, 'the run wrote a payslip');
		return { payslip, breakdown: Schema.decodeUnknownSync(PayslipBreakdown)(payslip.breakdown) };
	}).pipe(Effect.provide(workspace({ seed, now })));
const withEmployer = (seed: Seed, employer: JsonObject): Seed => ({
	...seed,
	entity_change: (seed.entity_change ?? []).map((row) => ({
		...row,
		...employer
	}))
});
const amount = (breakdown: PayslipBreakdown, code: string) =>
	breakdown.lines.find((line) => line.code === code)?.amount ?? 0;
/** The method pays more than the statute alone, which pays something. */
const lifted = (method: number, statutory: number, what: string) =>
	assert.ok(
		statutory > 0 && method > statutory,
		`${what}: ${method} with the method, ${statutory} without`
	);

// the weekly basis divides by the contract's weekly hours, so it lifts the hour only where the week is shorter than its
// days × daily hours
const OVERTIME_DAY = (hours: number) => ({
	date: '2026-02-02',
	shift: WORK,
	hours: hours + 2,
	overtime: 2
});
const LONG_REST_DAY = { date: '2026-02-01', shift: REST, hours: 11 };
const SHORT_REST_DAY = { date: '2026-02-08', shift: REST, hours: 1 };
const roster = (
	hours: number,
	days: number,
	employer: JsonObject,
	week = hours * days,
	roster: Parameters<typeof pack>[4] = [OVERTIME_DAY(hours), LONG_REST_DAY, SHORT_REST_DAY]
) =>
	withEmployer(
		pack(
			'ZO',
			'Asia/Kuala_Lumpur',
			{
				rate: { amount: 1927, unit: 'MONTHLY' },
				normal_hours_per_day: hours,
				normal_hours_per_week: week,
				normal_days_per_week: days,
				statutory_work_category: 'MANUAL_LABOUR',
				work_classification: 'EA_COVERED',
				residency_status: 'CITIZEN',
				wage_payment_method: 'BANK',
				allowances: {}
			},
			{},
			roster,
			[]
		),
		employer
	);
const FEBRUARY = '2026-02-20T02:00:00.000Z';

describe('employer pay methods', () => {
	it.live(
		'CONTRACT_WEEKLY pays a holiday worked at completed half hours × 2 × the company’s hour, floored at a two-day minimum',
		() =>
			Effect.gen(function* () {
				const SALARY = 3120;
				const HOLIDAY = '2026-02-08';
				// The test rule values one day at 1/26 of monthly wages.
				const floor = 2 * (SALARY / 26);
				const holidayPay = (hours: number, weeklyHours: number) =>
					slip(
						withEmployer(
							pack(
								'ZO',
								'Asia/Kuala_Lumpur',
								{ ...packTerms(SALARY, 'MANUAL_LABOUR'), normal_hours_per_week: weeklyHours },
								{},
								[{ date: HOLIDAY, shift: WORK, hours }],
								[{ date: HOLIDAY, kind: 'PUBLIC_HOLIDAY' }]
							),
							{ pay_methods: { overtime_hour_basis: 'CONTRACT_WEEKLY' } }
						),
						'2026-02',
						FEBRUARY
					).pipe(Effect.map(({ breakdown }) => amount(breakdown, 'HOLIDAY_WORK')));
				// 5 h at 40 h/week (180) is below the statutory two-day floor (240): keeps the floor
				assert.equal(yield* holidayPay(5, 40), floor);
				// 7.75 h at 36 h/week counts 7.5 completed half hours (7.5 × 2 × 20 = 300), above the floor
				assert.equal(yield* holidayPay(7.75, 36), 7.5 * 2 * ((SALARY * 12) / (52 * 36)));
			})
	);

	it.live(
		'CONTRACT_WEEKLY lifts an 8 h × 6 worker’s overtime hour on a 45 h week, not the rest-day day',
		() =>
			Effect.gen(function* () {
				const statutory = yield* slip(roster(8, 6, {}, 45), '2026-02', FEBRUARY);
				const weekly = yield* slip(
					roster(8, 6, { pay_methods: { overtime_hour_basis: 'CONTRACT_WEEKLY' } }, 45),
					'2026-02',
					FEBRUARY
				);
				lifted(
					amount(weekly.breakdown, 'OVERTIME'),
					amount(statutory.breakdown, 'OVERTIME'),
					'OVERTIME'
				);
				// the 11 h rest day runs 3 h beyond the 8 normal hours
				lifted(
					amount(weekly.breakdown, 'REST_DAY_OVERTIME'),
					amount(statutory.breakdown, 'REST_DAY_OVERTIME'),
					'REST_DAY_OVERTIME'
				);
				assert.ok(amount(statutory.breakdown, 'REST_DAY_WORK') > 0);
				assert.equal(
					amount(weekly.breakdown, 'REST_DAY_WORK'),
					amount(statutory.breakdown, 'REST_DAY_WORK')
				);
			})
	);

	it.live('a 7.5 h × 6 contract is paid the same hour either way', () =>
		Effect.gen(function* () {
			const statutory = yield* slip(roster(7.5, 6, {}), '2026-02', FEBRUARY);
			const weekly = yield* slip(
				roster(7.5, 6, { pay_methods: { overtime_hour_basis: 'CONTRACT_WEEKLY' } }),
				'2026-02',
				FEBRUARY
			);
			assert.ok(amount(statutory.breakdown, 'OVERTIME') > 0);
			assert.equal(amount(weekly.breakdown, 'OVERTIME'), amount(statutory.breakdown, 'OVERTIME'));
		})
	);

	it.live(
		'a rest-day multiple of 2 lifts a long rest day; a 1 h shift keeps the half-day floor, which pays more',
		() =>
			Effect.gen(function* () {
				const method = { pay_methods: { rest_day_hourly_multiplier: 2 } };
				const restDay = (employer: JsonObject, day: typeof LONG_REST_DAY) =>
					slip(roster(9, 5, employer, 45, [day]), '2026-02', FEBRUARY).pipe(
						Effect.map(({ breakdown }) => amount(breakdown, 'REST_DAY_WORK'))
					);
				lifted(
					yield* restDay(method, LONG_REST_DAY),
					yield* restDay({}, LONG_REST_DAY),
					'REST_DAY_WORK'
				);
				// the Act's own half day: the month's wages / 26 (s.60I(1A)), not the pack's day
				assert.equal(yield* restDay(method, SHORT_REST_DAY), 37.06);
			})
	);
});

const NIGHT = uuid(14);
// Clocked 21:55 to 06:05 on a 22:00–06:00 shift with an unpaid 00:30–01:30 break: fewer night hours worked than the
// clocked span holds, so the span pays more on a working day; on a regular holiday the statute's premium pays more.
const nightBase = (holidays: Parameters<typeof pack>[5]) =>
	pack(
		'ZN',
		'Asia/Manila',
		{
			rate: { amount: 15650, unit: 'MONTHLY' },
			normal_hours_per_day: 8,
			normal_hours_per_week: 48,
			normal_days_per_week: 6,
			statutory_work_category: 'NON_FIELD',
			work_classification: 'RANK_AND_FILE',
			residency_status: 'CITIZEN',
			wage_payment_method: 'BANK',
			allowances: {}
		},
		{},
		[],
		holidays
	);
const WORKING_NIGHT = '2026-02-10';
const HOLIDAY_NIGHT = '2026-02-11';
const nightsWorked = (employer: JsonObject, nights = [WORKING_NIGHT, HOLIDAY_NIGHT]) => {
	const base = nightBase([{ date: HOLIDAY_NIGHT, kind: 'PUBLIC_HOLIDAY' }]);
	return withEmployer(
		{
			...base,
			shift_definition: [
				...(base.shift_definition ?? []),
				{
					id: NIGHT,
					entity_id: ENTITY,
					code: 'NIGHT',
					name: 'NIGHT',
					effective_range: { from: '2025-01-01', to: null },
					variant: {
						day_type: 'WORK',
						start_time: '22:00',
						end_time: '06:00',
						ends_next_day: true,
						breaks: [{ start_time: '00:30', end_time: '01:30', paid: false }]
					}
				}
			],
			roster_entry: nights.map((date, index) => ({
				id: uuid(200 + index),
				employment_id: uuid(6),
				work_date: date,
				shift_definition_id: NIGHT,
				actual_worked_intervals: [{ start: `${date}T13:55:00.000Z`, end: `${date}T22:05:00.000Z` }],
				planned_overtime_intervals: null,
				findings: []
			}))
		},
		employer
	);
};

describe('night differential basis', () => {
	const premium = (employer: JsonObject, nights?: string[]) =>
		slip(nightsWorked(employer, nights), '2026-02', FEBRUARY).pipe(
			Effect.map(({ breakdown }) => amount(breakdown, 'NIGHT_PREMIUM'))
		);
	it.live('CLOCK_SPAN pays the clocked span per shift, never below the statute', () =>
		Effect.gen(function* () {
			const span = { pay_methods: { night_differential_basis: 'CLOCK_SPAN' } };
			lifted(
				yield* premium(span, [WORKING_NIGHT]),
				yield* premium({}, [WORKING_NIGHT]),
				'a working night'
			);
			// on the holiday the statute's premium is the greater: the shift keeps it
			const statute = yield* premium({}, [HOLIDAY_NIGHT]);
			assert.ok(statute > 0);
			assert.equal(yield* premium(span, [HOLIDAY_NIGHT]), statute);
		})
	);

	it.live('WHOLE_NIGHT pays a worked night shift the whole shift’s premium at the day’s rate', () =>
		Effect.gen(function* () {
			const whole = { pay_methods: { night_differential_basis: 'WHOLE_NIGHT' } };
			lifted(
				yield* premium(whole, [WORKING_NIGHT]),
				yield* premium({}, [WORKING_NIGHT]),
				'a working night'
			);
			lifted(
				yield* premium(whole, [HOLIDAY_NIGHT]),
				yield* premium({}, [HOLIDAY_NIGHT]),
				'a holiday night'
			);
		})
	);
});

describe('contribution split', () => {
	// Paid twice a month. The first run charges the whole month on its estimate; three no-pay days then lower the second
	// half's wages, and the second run settles the month on what was paid: what the first over-charged comes back.
	it.live(
		'FIRST_RUN charges the month on the first run and settles its actual wages on the second',
		() => {
			const base = withEmployer(nightBase([]), {
				pay_methods: { contribution_split: 'FIRST_RUN' }
			});
			const seed: Seed = {
				...base,
				pay_group: (base.pay_group ?? []).map((row) => ({
					...row,
					payment_schedule: {
						frequency: 'SEMI_MONTHLY',
						business_day: 'PREVIOUS',
						non_working_weekdays: [0, 6],
						short_month: 'LAST_DAY',
						pay_days: [15, 31]
					}
				}))
			};
			return Effect.gen(function* () {
				const t = yield* TestWorkspace;
				const shares = (period: string) =>
					Effect.gen(function* () {
						yield* pay(t, period);
						const { payslip, payroll_run } = yield* storedQuery(t, {
							payslip: { limit: 2 },
							payroll_run: { limit: 2 }
						});
						const row = payslip.rows.find(
							(slip) =>
								slip.payroll_run_id === payroll_run.rows.find((run) => run.period === period)?.id
						);
						assert.ok(row !== undefined, period);
						const { statutory } = Schema.decodeUnknownSync(PayslipBreakdown)(row.breakdown);
						return Object.fromEntries(
							['FUND'].map((code) => {
								const paid = statutory.find((scheme) => scheme.code === code);
								return [code, [paid?.employee ?? 0, paid?.employer ?? 0]];
							})
						);
					});
				const first = yield* shares('2026-02-1');
				for (const [code, [employee = 0, employer = 0]] of Object.entries(first))
					assert.ok(employee >= 0 && employer > 0, `${code} is charged on the first run`);
				yield* t.as(t.admin).pipe(
					Effect.andThen((caller) =>
						caller.act({
							'leave_catalog_entry.create': [
								leaveCreate({
									entity_id: ENTITY,
									employment_id: idOf('employment', uuid(6)),
									catalog_code: 'NPL',
									days: wholeDays('2026-02-17', '2026-02-18', '2026-02-19')
								})
							]
						})
					)
				);
				const second = yield* shares('2026-02-2');
				// nothing is charged twice: the second run only settles, and what the lower wages over-charged comes back
				for (const [code, [employee = 0, employer = 0]] of Object.entries(second)) {
					assert.ok(
						employee <= 0 && employer <= 0,
						`${code} is not charged again: ${JSON.stringify({ first, second })}`
					);
					const [paid = 0, cost = 0] = first[code] ?? [];
					assert.ok(paid + employee >= 0 && cost + employer >= 0, `${code} gives back no more`);
				}
				assert.ok(
					Object.values(second).some(([employee = 0]) => employee < 0),
					JSON.stringify(second)
				);
			}).pipe(Effect.provide(workspace({ seed, now: '2026-03-05T02:00:00.000Z' })));
		}
	);
});

describe('benefit exclusion', () => {
	// A monthly benefit past its own tax-free limit. Pooled, the excess sits in the yearly exclusion and the month
	// withholds nothing on it; taxed as paid, the month's withholding rises by a share of the benefit.
	it.live('EXCESS_TAXED taxes a benefit past its own limit in the month it is paid', () =>
		Effect.gen(function* () {
			const seed = (employer: JsonObject): Seed =>
				withEmployer(
					pack(
						'ZN',
						'Asia/Manila',
						{
							rate: { amount: 130_000, unit: 'MONTHLY' },
							normal_hours_per_day: 8,
							normal_hours_per_week: 48,
							normal_days_per_week: 6,
							statutory_work_category: 'NON_FIELD',
							work_classification: 'RANK_AND_FILE',
							residency_status: 'CITIZEN',
							wage_payment_method: 'BANK',
							allowances: { meal: { amount: 4500 } }
						},
						{},
						[],
						[]
					),
					employer
				);
			const tax = (breakdown: PayslipBreakdown) =>
				breakdown.statutory.find((row) => row.code === 'TAX')?.employee ?? 0;
			const paid = yield* slip(seed({}), '2026-02', FEBRUARY);
			const projected = yield* slip(
				seed({ pay_methods: { benefit_exclusion: 'EXCESS_TAXED' } }),
				'2026-02',
				FEBRUARY
			);
			const more = tax(projected.breakdown) - tax(paid.breakdown);
			assert.ok(more > 0 && more < 4500, `TAX on the excess: ${more}`);
		})
	);
});

describe('health insurance billed a month in arrears', () => {
	const billingSeed = (billing: 'CURRENT' | 'ARREARS'): Seed => {
		const packed = withEmployer(pack('ZB', 'Asia/Jakarta', packTerms(10_000_000), {}, [], []), {
			pay_methods: { health_billing: billing }
		});
		return {
			...packed,
			employment: (packed.employment ?? []).map((row) => ({
				...row,
				effective_range: { from: '2026-02-10', to: '2026-04-30' },
				ending: { kind: 'exit', ground: 'RESIGNATION', encash_leave: true },
				service_started_on: '2026-02-10'
			})),
			contract_terms: (packed.contract_terms ?? []).map((row) => ({
				...row,
				effective_from: '2026-02-10'
			})),
			statutory_parameters: (packed.statutory_parameters ?? []).map((row) => ({
				...row,
				effective_from: '2026-02-10'
			}))
		};
	};
	const charged = (billing: 'CURRENT' | 'ARREARS') =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			const out: (readonly number[])[] = [];
			for (const month of ['2026-02', '2026-03', '2026-04']) {
				yield* pay(t, month);
				const lines = yield* ownLines(t, month);
				out.push([lines['FUND/EMPLOYEE'] ?? 0, lines['FUND_EMPLOYER/EMPLOYER'] ?? 0]);
			}
			yield* ledgerWhole(t);
			return out;
		}).pipe(
			Effect.provide(workspace({ seed: billingSeed(billing), now: '2026-04-28T02:00:00.000Z' }))
		);

	it.live(
		'the joining month charges nothing, the last payslip two months, and the employment pays the same',
		() =>
			Effect.gen(function* () {
				const [, march] = yield* charged('CURRENT');
				const arrears = yield* charged('ARREARS');
				assert.ok(march !== undefined);
				const [employee = 0, employer = 0] = march;
				assert.ok(employee !== 0 && employer !== 0);
				assert.deepEqual(arrears, [[0, 0], march, [employee * 2, employer * 2]]);
			})
	);
});
