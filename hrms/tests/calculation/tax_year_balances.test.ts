// What a run reads of earlier runs comes from the balance: the tax year to date under the year's key, the months a
// formula reads under their pay month's key, twelve back and no further. The synthetic rule set is the fixture unless a
// test says why not.
import assert from 'node:assert/strict';
import { describe, it } from '@effect/vitest';
import { PlainDate } from '@norbital-ai/fuselage';
import { TestWorkspace, type Kit } from '@norbital-ai/fuselage-cli/test';
import { Effect, Schema } from 'effect';
import { viewOf } from '../../src/data/model/employee_profile/employee_balance/service/core.ts';
import { PayslipBreakdown } from '../../src/data/model/payroll_run/service/payslip_breakdown.ts';
import { idOf } from '../../src/lib/reads.ts';
import { pay, run } from '../amendment_kit.ts';
import {
	ENTITY,
	accountsIn,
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
/** One person on `amount` a month from `from`, with a fictional withholding rule. */
const example = (amount: number, from = '2025-01-01'): Seed =>
	stintOver(
		lawWith(pack('ZZ', 'Asia/Kuala_Lumpur', packTerms(amount), {}, [], []), {
			statutory_contribution_catalog: {
				TAX: { employee_amount: 'return ctx.subtotals.ADDITIONAL_WAGES * 0.036;' }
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
const months = (year: number) =>
	Array.from({ length: 12 }, (_, i) => `${year}-${String(i + 1).padStart(2, '0')}`);
/** What a formula reads on a pay date, as a run builds it. */
const view = (t: Kit, scope: string, payDate: string) =>
	accountsIn(t).pipe(
		Effect.map((accounts) =>
			Schema.decodeUnknownSync(
				Schema.Struct({
					ytd: Schema.Record(Schema.String, Schema.Number),
					month: Schema.Record(Schema.String, Schema.Number)
				})
			)(viewOf(accounts, scope, 1, payDate))
		)
	);

/** What each calendar year holds of a pay checkpoint, the checkpoint under it taken off, and of a statutory row paid. */
const posted = (t: Kit, benefit: string, below: string, tax: string) =>
	accountsIn(t).pipe(
		Effect.map((accounts) => {
			const years = (family: string, code: string, measure: string) =>
				Object.entries(accounts[family]?.[code] ?? {}).flatMap(([period, measures]) =>
					period.includes('.Y.') ? [[period, measures[measure] ?? 0] as const] : []
				);
			const under = new Map(years('pay', below, 'total'));
			return [
				...years('pay', benefit, 'total').map(
					([period, total]) => `${period} ${total - (under.get(period) ?? 0)}`
				),
				...years('statutory', tax, 'paid').map(([period, paid]) => `${period} ${paid}`)
			];
		})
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
			return Effect.gen(function* () {
				const t = yield* TestWorkspace;
				for (const period of ['2026-01', '2026-02', '2026-12', '2027-01', '2027-02'])
					yield* pay(t, period);
				const { ytd, month } = yield* view(t, 'ZZ', '2027-02-25');
				assert.ok(Math.abs((ytd['BASIC'] ?? 0) - 2 * salary) < 0.01);
				assert.equal(month['2027-02.BASIC'], salary);
				// December, past the year end, and February a year back are read; January a year back is not
				assert.equal(month['2026-12.BASIC'], salary);
				assert.equal(month['2026-02.BASIC'], salary);
				assert.equal(
					Object.keys(month).some((key) => key.startsWith('2026-01.')),
					false
				);
				// out of what a formula reads is not gone: the month stays held in the balance
				const accounts = yield* accountsIn(t);
				assert.equal(accounts.pay?.['BASIC']?.['ZZ.M.2026-01-01']?.['total'], salary);
				assert.ok(
					Math.abs((accounts.pay?.['BASIC']?.['ZZ.Y.2026-01-01']?.['total'] ?? 0) - 3 * salary) <
						0.01
				);
			}).pipe(
				Effect.provide(workspace({ seed: example(salary), now: '2027-03-01T02:00:00.000Z' }))
			);
		}
	);

	// a year of 8,000 sums to 142.80000000000004 of EIS, past the digits the ledger keeps
	it.live(
		'crosses the year with float dust, and the new year’s first run can still be deleted and rerun',
		() => {
			const seed = example(8000);
			const january = (t: Kit) =>
				storedQuery(t, { payroll_run: { where: { period: { eq: '2027-01' } }, limit: 1 } });
			const basic = (t: Kit) =>
				view(t, 'ZZ', '2027-01-25').pipe(Effect.map(({ ytd }) => ytd['BASIC']));
			const year2026 = (t: Kit) =>
				accountsIn(t).pipe(
					Effect.map((accounts) => accounts.pay?.['BASIC']?.['ZZ.Y.2026-01-01']?.['total'])
				);
			return Effect.gen(function* () {
				const t = yield* TestWorkspace;
				for (const period of months(2026)) yield* pay(t, period);
				yield* run(t, '2027-01');
				assert.equal(yield* basic(t), 8000);
				const target = (yield* january(t)).payroll_run.rows[0];
				assert.ok(target !== undefined);
				yield* (yield* t.as(t.admin)).act({ 'payroll_run.delete': [{ target }] });
				yield* t.run_due();
				assert.equal(yield* year2026(t), 12 * 8000);
				assert.equal((yield* basic(t)) ?? 0, 0);
				yield* run(t, '2027-01');
				assert.equal(yield* basic(t), 8000);
			}).pipe(Effect.provide(workspace({ seed, now: '2027-02-01T02:00:00.000Z' })));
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
	it.live('posts what sits above the checkpoint under it, under the year’s key', () => {
		const BONUS = 20_000;
		const seed = example(10_000);
		return Effect.gen(function* () {
			const t = yield* TestWorkspace;
			yield* enter(t, 'BONUS', BONUS, '2026-03-10');
			yield* pay(t, '2026-03');
			const tax = yield* taxed(t, '2026-03', 'TAX');
			assert.ok(tax > 0);
			assert.deepEqual(yield* posted(t, 'ADDITIONAL_WAGES', 'ORDINARY_WAGES', 'TAX.employee'), [
				`ZZ.Y.2026-01-01 ${BONUS}`,
				`ZZ.Y.2026-01-01 ${tax}`
			]);
		}).pipe(Effect.provide(workspace({ seed, now: '2026-04-20T02:00:00.000Z' })));
	});

	it.live(
		'over two calendar years: the second year’s row reads what the first posted, each year under its own key',
		() => {
			const PAID = 100_000_000;
			const TAX = 'TAX';
			const seed = stintOver(
				lawWith(pack('ZY', 'Asia/Jakarta', packTerms(10_000_000), {}, [], []), {
					ledger: { ytd_scope: 'EMPLOYER' },
					statutory_contribution_catalog: {
						TAX: {
							employee_amount: `const prior = String(Number(ctx.as_of.slice(0, 4)) - 1);
							const amount = ctx.subtotals.ADDITIONAL_WAGES - ctx.subtotals.ORDINARY_WAGES;
							return amount * (get(ctx.balances.years, prior + '.ADDITIONAL_WAGES', 0) > 0 ? 0.057 : 0.034);`
						}
					}
				}),
				'2026-01-01'
			);
			return Effect.gen(function* () {
				const t = yield* TestWorkspace;
				yield* enter(t, 'BONUS', PAID, '2026-03-10');
				yield* pay(t, '2026-03');
				const first = yield* taxed(t, '2026-03', TAX);
				yield* enter(t, 'BONUS', PAID, '2027-04-10');
				yield* pay(t, '2027-04');
				const second = yield* taxed(t, '2027-04', TAX);
				// the same payment twice: only the first year's posting, read from the balance, can make the second differ
				assert.ok(first > 0);
				assert.notEqual(second, first);
				assert.deepEqual(
					yield* posted(t, 'ADDITIONAL_WAGES', 'ORDINARY_WAGES', `${TAX}.employee`),
					[
						`ZY.${ENTITY}.Y.2026-01-01 ${PAID}`,
						`ZY.${ENTITY}.Y.2027-01-01 ${PAID}`,
						`ZY.${ENTITY}.Y.2026-01-01 ${first}`,
						`ZY.${ENTITY}.Y.2027-01-01 ${second}`
					]
				);
			}).pipe(Effect.provide(workspace({ seed, now: '2027-04-20T02:00:00.000Z' })));
		}
	);
});

describe('a statutory row below zero with a refund route', () => {
	it.live(
		'pays the refund once on the run, and the balance holds what was withheld less what came back',
		() => {
			const seed = lawWith(pack('ZY', 'Asia/Jakarta', packTerms(10_000_000), {}, [], []), {
				ledger: { ytd_scope: 'EMPLOYER' },
				statutory_contribution_catalog: {
					TAX: {
						lookup: { below_zero: 'REFUND' },
						employee_amount: `const extra = ctx.subtotals.ADDITIONAL_WAGES - ctx.subtotals.ORDINARY_WAGES;
							if (ctx.as_of.slice(5, 7) !== '12') return extra * 0.07;
							return -Number(ctx.balances.statutory_contribution['TAX.employee'] ?? 0) * 0.25;`
					}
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
				const accounts = yield* accountsIn(t);
				for (const { code } of refunds) {
					const charged = all.reduce(
						(sum, row) =>
							sum + (row.breakdown.statutory.find((one) => one.code === code)?.employee ?? 0),
						0
					);
					assert.ok(
						Math.abs(
							(accounts.statutory?.[`${code}.employee`]?.[`ZY.${ENTITY}.Y.2026-01-01`]?.['paid'] ??
								0) - charged
						) < 0.01
					);
				}
				// the refund is paid once
				yield* run(t, '2027-01');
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
