// Two ways a law row is reached from outside the month's own chain: an ad hoc entry that posts to a statutory account
// (a tax instalment the authority directs) counts as that scheme's amount withheld without entering the base the scheme
// is worked out from; and terms signed after their first month's pay date pays those days as line-preserving back pay
// of the period it was signed in. The rules are synthetic. each figure is the same run without the entry,
// or the test's own salary and dates.
import assert from 'node:assert/strict';
import { describe, it } from '@effect/vitest';
import { PlainDate } from '@norbital-ai/fuselage';
import { TestWorkspace } from '@norbital-ai/fuselage-cli/test';
import { Effect } from 'effect';
import { idOf } from '../../src/lib/reads.ts';
import { books } from '../books.ts';
import { backPayFor, ownLines, pay, run, slip } from '../pay_kit.ts';
import {
	ENTITY,
	ledgerRows,
	pack,
	storedQuery,
	ledgerWhole,
	uuid,
	workspace,
	decimalNumber,
	lawWith,
	packTerms,
	Company,
	type Stage
} from '../kit.ts';

const EMPLOYMENT = idOf('employment', uuid(6));
const salaryFixture = (amount: number) =>
	pack('ZZ', 'Asia/Kuala_Lumpur', packTerms(amount), {}, [], []);

describe('a tax instalment posted to the tax scheme’s account', () => {
	const seed = lawWith(salaryFixture(8227), {
		adhoc_catalog: {
			EXTRA_TAX_INSTALMENT: {
				lookup: {
					accounts: [
						{ account: 'statutory', code: 'EXTRA_TAX.employee', measure: 'paid', operation: 'ADD' }
					]
				},
				subtotal: 'NET',
				direction: 'DEDUCT',
				party: 'EMPLOYEE',
				off_cycle_eligible: false,
				conversion: 'return ctx.entry.quantity;',
				description: 'Deduct the directed amount separately.'
			}
		}
	});
	const INSTALMENT = 1115;
	const directed = (t: Stage) =>
		t.as(t.admin).pipe(
			Effect.andThen((caller) =>
				caller.act({
					'adhoc_catalog_entry.create': [
						{
							employment_id: EMPLOYMENT,
							catalog_code: 'EXTRA_TAX_INSTALMENT',
							description: 'Directed instalment',
							quantity: String(INSTALMENT),
							unit: 'MONEY',
							incurred_on: PlainDate.make('2026-02-01')
						}
					]
				})
			)
		);

	it.live(
		'is deducted and counted as tax withheld, and kept out of the tax the next months are worked out from',
		() =>
			Effect.gen(function* () {
				const plain = yield* Effect.gen(function* () {
					const t = yield* TestWorkspace;
					yield* pay(t, '2026-02');
					yield* pay(t, '2026-03');
					return [yield* ownLines(t, '2026-02'), yield* ownLines(t, '2026-03')];
				}).pipe(Effect.provide(workspace({ seed, now: '2026-03-20T02:00:00.000Z' })));
				const t = yield* TestWorkspace;
				yield* directed(t);
				yield* pay(t, '2026-02');
				const february = yield* ownLines(t, '2026-02');
				assert.ok((february['TAX/EMPLOYEE'] ?? 0) < 0);
				assert.equal(february['EXTRA_TAX_INSTALMENT/EMPLOYEE'], -INSTALMENT);
				assert.equal(
					february['TAX/EMPLOYEE'],
					plain[0]?.['TAX/EMPLOYEE'],
					'the tax is worked out as without it'
				);
				const { payslip } = yield* storedQuery(t, {
					payslip: { where: { payroll_run_id: { is: { period: { eq: '2026-02' } } } }, limit: 1 }
				});
				assert.equal(
					decimalNumber(payslip.rows[0]?.tax_withheld),
					-(february['TAX/EMPLOYEE'] ?? 0) + INSTALMENT,
					'tax withheld is the scheme’s amount and the instalment'
				);
				// the next month's tax reads the year's tax without the instalment
				yield* pay(t, '2026-03');
				assert.equal((yield* ownLines(t, '2026-03'))['TAX/EMPLOYEE'], plain[1]?.['TAX/EMPLOYEE']);
				const posted = (yield* ledgerRows(t)).filter(
					(row) => row.account === 'statutory' && row.code === 'EXTRA_TAX.employee'
				);
				assert.deepEqual(
					posted.map((row) => [row.measure, decimalNumber(row.amount)]),
					[['paid', INSTALMENT]]
				);
				yield* ledgerWhole(t);
				assert.ok((yield* slip(t, '2026-02')).net > 0);
			}).pipe(Effect.provide(workspace({ seed, now: '2026-03-20T02:00:00.000Z' })))
	);
});

describe('a joiner signed after the month’s pay date', () => {
	// joined on 23 February and signed on 26 February, the day after February's pay date
	const SALARY = 4000;
	const base = salaryFixture(SALARY);
	const seed = {
		...base,
		employment: (base.employment ?? []).map((row) => ({
			...row,
			effective_range: { from: '2026-02-23', to: null },
			service_started_on: '2026-02-23'
		})),
		contract_terms: (base.contract_terms ?? []).map((row) => ({
			...row,
			effective_from: '2026-02-23',
			signed_on: '2026-02-26'
		})),
		statutory_parameters: (base.statutory_parameters ?? []).map((row) => ({
			...row,
			effective_from: '2026-02-23'
		}))
	};

	it.live(
		'is paid the first days as line-preserving back pay of the next month (no synthetic BPAYBS)',
		() =>
			Effect.gen(function* () {
				const t = yield* Company;
				const february = yield* pay(t, '2026-02');
				const { payslip } = yield* storedQuery(t, {
					payslip: { where: { payroll_run_id: { eq: february.id } }, limit: 1 }
				});
				assert.deepEqual(payslip.rows, [], 'nothing was signed by February’s pay date');
				yield* run(t, '2026-03');
				const march = yield* ownLines(t, '2026-03');
				assert.equal(march['BASIC/EMPLOYEE'], SALARY);
				assert.equal(march['BPAYBS/EMPLOYEE'], undefined);
				// 6 of February's 28 calendar days: BASIC +4000 less 22 unworked days prorated
				const back = yield* backPayFor(t, '2026-03', '2026-02');
				assert.equal(back['BASIC/EMPLOYEE'], SALARY);
				const netBack = Number(
					((back['BASIC/EMPLOYEE'] ?? 0) + (back['PRORATED/EMPLOYEE'] ?? 0)).toFixed(2)
				);
				assert.equal(netBack, Math.round(((SALARY * 6) / 28) * 100) / 100);
			}).pipe(Effect.provide(books({ seed, now: '2026-03-20T02:00:00.000Z' })))
	);
});
