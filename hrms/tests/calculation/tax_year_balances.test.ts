// What a run reads of the months before it: the tax year to date, each calendar year, and by pay month the twelve before
// it and no further. A scheme of the test law shows a figure as the formula read it. The synthetic rule set is the
// fixture.
import assert from 'node:assert/strict';
import { describe, it } from '@effect/vitest';
import { PlainDate } from '@norbital-ai/fuselage';
import { TestWorkspace, type Kit } from '@norbital-ai/fuselage-cli/test';
import { Effect, Schema } from 'effect';
import { PayslipBreakdown } from '../../src/data/model/payroll_run/service/payslip_breakdown.ts';
import type { JsonObject } from '../../src/lib/contracts.ts';
import { idOf } from '../../src/lib/reads.ts';
import { cents, pay, run } from '../pay_kit.ts';
import {
	ENTITY,
	pack,
	storedQuery,
	uuid,
	workspace,
	lawWith,
	packTerms,
	stintOver
} from '../kit.ts';

const EMPLOYMENT = idOf('employment', uuid(6));
type Seed = ReturnType<typeof pack>;
/** A scheme that takes nothing and costs the company what a formula reads: the figure stands on the payslip. */
const reading = (read: string) => ({
	description: 'What a formula reads.',
	kind: 'CONTRIBUTION',
	depends_on: [],
	subtotal: 'NET',
	employer_cost_subtotal: 'NET',
	balance_window: 'YEAR',
	lookup: {},
	eligibility: 'return true;',
	employee_amount: 'return 0;',
	employer_amount: `return ${read};`
});
/** What a balance holds under a code: nothing is no key at all. */
const held = (balance: string, code: string) =>
	`(Object.hasOwn(get(ctx, 'balances.${balance}', {}), '${code}') ? get(ctx, 'balances.${balance}', {})['${code}'] : 0)`;
/** One person on `amount` a month from `from`, with a fictional withholding rule and these schemes beside it. */
const example = (amount: number, from = '2025-01-01', schemes: JsonObject = {}): Seed =>
	stintOver(
		lawWith(pack('ZZ', 'Asia/Kuala_Lumpur', packTerms(amount), {}, [], []), {
			statutory_contribution_catalog: {
				TAX: { employee_amount: 'return ctx.subtotals.ADDITIONAL_WAGES * 0.036;' },
				...schemes
			}
		}),
		from
	);
const enter = (t: Kit, code: string, quantity: number, on: string) =>
	Effect.flatMap(t.as(t.admin), (caller) =>
		caller.act({
			'adhoc_catalog_entry.create': [
				{
					entity_id: ENTITY,
					employment_id: EMPLOYMENT,
					catalog_code: code,
					description: code,
					quantity: String(quantity),
					incurred_on: PlainDate.unsafe(on)
				}
			]
		})
	);
const slips = (t: Kit) =>
	storedQuery(t, { payslip: { limit: 100 }, payroll_run: { limit: 100 } }).pipe(
		Effect.map((got) =>
			got.payslip.rows
				.map((slip) => ({
					period: got.payroll_run.rows.find((row) => row.id === slip.payroll_run_id)?.period ?? '',
					breakdown: Schema.decodeUnknownSync(PayslipBreakdown)(slip.breakdown)
				}))
				.sort((a, b) => a.period.localeCompare(b.period))
		)
	);
/** What the reading schemes of a period's payslip read, by code. */
const read = (t: Kit, period: string) =>
	slips(t).pipe(
		Effect.map((all) =>
			Object.fromEntries(
				(all.find((one) => one.period === period)?.breakdown.statutory ?? [])
					.filter((row) => !['FUND', 'TAX'].includes(row.code))
					.map((row) => [row.code, row.employer])
			)
		)
	);
const taxed = (t: Kit, period: string, code: string) =>
	slips(t).pipe(
		Effect.map(
			(all) =>
				all
					.find((one) => one.period === period)
					?.breakdown.statutory.find((row) => row.code === code)?.employee ?? 0
		)
	);

describe('the tax year to date', () => {
	it.live(
		'restarts at the year end, while a formula still reads the twelve months before it and no further',
		() => {
			// a salary in cents, on both sides of the read window and year end: BASIC is kept by month and year
			const salary = 3333.33;
			const seed = example(salary, '2025-01-01', {
				THIS_YEAR: reading(held('ytd', 'BASIC')),
				LAST_YEAR: reading(held('years.2026', 'BASIC')),
				DECEMBER: reading(held('month', '2026-12.BASIC')),
				FEBRUARY: reading(held('month', '2026-02.BASIC')),
				JANUARY: reading(held('month', '2026-01.BASIC'))
			});
			return Effect.gen(function* () {
				const t = yield* TestWorkspace;
				yield* pay(t, '2026-01');
				// the months still open before a draft count towards it
				yield* run(t, '2027-02');
				assert.deepEqual(yield* read(t, '2027-02'), {
					// the new year holds its January alone
					THIS_YEAR: salary,
					LAST_YEAR: cents(12 * salary),
					// December, past the year end, and February a year back are read by month; January a year back is not
					DECEMBER: salary,
					FEBRUARY: salary,
					JANUARY: 0
				});
			}).pipe(Effect.provide(workspace({ seed, now: '2027-03-01T02:00:00.000Z' })));
		}
	);

	it.live("a top-up paid a month late reaches the year's tax all the same", () => {
		// joined in November: November and December are the tax year's only months
		const seed = example(6000, '2026-11-01');
		const withheld = (late: boolean) =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				if (!late) yield* enter(t, 'BONUS', 30_000, '2026-11-10');
				yield* pay(t, '2026-11');
				if (late) yield* enter(t, 'BONUS', 30_000, '2026-12-10');
				yield* run(t, '2026-12');
				const november = yield* taxed(t, '2026-11', 'TAX');
				const december = yield* taxed(t, '2026-12', 'TAX');
				return { december, total: Number((november + december).toFixed(2)) };
			}).pipe(Effect.provide(workspace({ seed, now: '2026-12-20T02:00:00.000Z' })));
		return Effect.gen(function* () {
			const on = yield* withheld(false);
			const late = yield* withheld(true);
			assert.ok(on.total > 0);
			assert.equal(late.total, on.total);
			assert.ok(late.december > on.december);
		});
	});
});

describe('a benefit', () => {
	it.live('reads back as what sits above the checkpoint under it, beside the tax it bore', () => {
		const BONUS = 20_000;
		const seed = example(10_000, '2025-01-01', {
			BENEFIT: reading(`${held('ytd', 'ADDITIONAL_WAGES')} - ${held('ytd', 'ORDINARY_WAGES')}`),
			WITHHELD: reading(held('statutory_contribution', 'TAX.employee'))
		});
		return Effect.gen(function* () {
			const t = yield* TestWorkspace;
			yield* enter(t, 'BONUS', BONUS, '2026-03-10');
			yield* pay(t, '2026-03');
			const tax = yield* taxed(t, '2026-03', 'TAX');
			assert.ok(tax > 0);
			yield* run(t, '2026-04');
			assert.deepEqual(yield* read(t, '2026-04'), { BENEFIT: BONUS, WITHHELD: tax });
		}).pipe(Effect.provide(workspace({ seed, now: '2026-04-20T02:00:00.000Z' })));
	});

	it.live(
		'over two calendar years: the second year’s row reads what the first paid, and each year reads back its own',
		() => {
			const PAID = 100_000_000;
			const benefitOf = (year: string) =>
				reading(
					`${held(`years.${year}`, 'ADDITIONAL_WAGES')} - ${held(`years.${year}`, 'ORDINARY_WAGES')}`
				);
			const taxOf = (year: string) => reading(held(`years.${year}`, 'TAX.employee'));
			const seed = stintOver(
				lawWith(pack('ZY', 'Asia/Jakarta', packTerms(10_000_000), {}, [], []), {
					ledger: { ytd_scope: 'EMPLOYER' },
					statutory_contribution_catalog: {
						TAX: {
							employee_amount: `const prior = String(Number(ctx.as_of.slice(0, 4)) - 1);
							const amount = ctx.subtotals.ADDITIONAL_WAGES - ctx.subtotals.ORDINARY_WAGES;
							return amount * (get(ctx, 'balances.years.' + prior + '.ADDITIONAL_WAGES', 0) > 0 ? 0.057 : 0.034);`
						},
						FIRST_BENEFIT: benefitOf('2026'),
						FIRST_TAX: taxOf('2026'),
						SECOND_BENEFIT: benefitOf('2027'),
						SECOND_TAX: taxOf('2027')
					}
				}),
				'2026-01-01'
			);
			return Effect.gen(function* () {
				const t = yield* TestWorkspace;
				yield* enter(t, 'BONUS', PAID, '2026-12-10');
				yield* pay(t, '2026-12');
				const first = yield* taxed(t, '2026-12', 'TAX');
				yield* enter(t, 'BONUS', PAID, '2027-01-10');
				yield* pay(t, '2027-01');
				const second = yield* taxed(t, '2027-01', 'TAX');
				// the same payment twice: only what the first year paid can make the second differ
				assert.ok(first > 0);
				assert.notEqual(second, first);
				yield* run(t, '2027-02');
				assert.deepEqual(yield* read(t, '2027-02'), {
					FIRST_BENEFIT: PAID,
					FIRST_TAX: first,
					SECOND_BENEFIT: PAID,
					SECOND_TAX: second
				});
			}).pipe(Effect.provide(workspace({ seed, now: '2027-02-20T02:00:00.000Z' })));
		}
	);
});

describe('a statutory row below zero with a refund route', () => {
	it.live(
		'pays the refund once on the run, and the year reads back what was withheld less what came back',
		() => {
			const seed = lawWith(pack('ZY', 'Asia/Jakarta', packTerms(10_000_000), {}, [], []), {
				ledger: { ytd_scope: 'EMPLOYER' },
				statutory_contribution_catalog: {
					TAX: {
						lookup: { below_zero: 'REFUND' },
						employee_amount: `const extra = ctx.subtotals.ADDITIONAL_WAGES - ctx.subtotals.ORDINARY_WAGES;
							if (ctx.as_of.slice(5, 7) !== '12') return extra * 0.07;
							return -Number(${held('statutory_contribution', 'TAX.employee')}) * 0.25;`
					},
					WITHHELD: reading(held('years.2026', 'TAX.employee'))
				}
			});
			return Effect.gen(function* () {
				const t = yield* TestWorkspace;
				// a one-month spike withholds at that month's high rate; December settles the year and comes back negative
				yield* enter(t, 'BONUS', 200_000_000, '2026-10-10');
				for (const period of ['2026-10', '2026-11', '2026-12']) yield* pay(t, period);
				const all = yield* slips(t);
				const december = all.find((row) => row.period === '2026-12');
				const refunds = (december?.breakdown.statutory ?? []).filter((row) => row.employee < 0);
				assert.ok(refunds.length > 0, 'December refunded nothing');
				for (const { code, employee } of refunds) {
					const line = december?.breakdown.lines.find((row) => row.code === code);
					assert.equal(line?.direction, 'ADD');
					assert.equal(line?.amount, -employee);
				}
				const charged = all.reduce(
					(sum, row) =>
						sum + (row.breakdown.statutory.find((one) => one.code === 'TAX')?.employee ?? 0),
					0
				);
				// the refund is paid once
				yield* run(t, '2027-01');
				assert.equal((yield* read(t, '2027-01'))['WITHHELD'], cents(charged));
				const january = (yield* slips(t)).find((row) => row.period === '2027-01');
				for (const { code } of refunds)
					assert.notEqual(
						january?.breakdown.lines.find((row) => row.code === code)?.direction,
						'ADD'
					);
			}).pipe(Effect.provide(workspace({ seed, now: '2027-02-20T02:00:00.000Z' })));
		}
	);
});
