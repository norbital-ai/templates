// Verify amendments across a tier boundary and a fixed rate, including both parties and a subsequent rollback.
import assert from 'node:assert/strict';
import { describe, it } from '@effect/vitest';
import { PlainDate } from '@norbital-ai/fuselage';
import { TestWorkspace, type Kit } from '@norbital-ai/fuselage-cli/test';
import { Effect } from 'effect';
import { idOf } from '../../src/lib/reads.ts';
import type { JsonObject } from '../../src/lib/foundation.ts';
import {
	amendments,
	backPayFor,
	carriedFor,
	cents,
	dates,
	paidInAll,
	pay,
	slip
} from '../amendment_kit.ts';
import {
	EMPLOYMENT,
	ENTITY,
	WORK,
	current,
	ledgerWhole,
	pack,
	lawWith,
	packTerms,
	storedQuery,
	workspace
} from '../kit.ts';

const STINT = idOf('employment', EMPLOYMENT);
const weekdays = (month: string) =>
	dates(month).filter((date) => ![0, 6].includes(new Date(`${date}T00:00:00Z`).getUTCDay()));

const rosteredPack = (
	code: 'ZT' | 'ZF',
	zone: string,
	monthly: number,
	months: readonly string[],
	extra: {
		readonly statutory?: JsonObject;
		readonly profile?: JsonObject;
	} = {}
): ReturnType<typeof pack> => {
	const base = lawWith(
		pack(
			code,
			zone,
			packTerms(monthly, code === 'ZT' ? 'MANUAL_LABOUR' : undefined),
			extra.statutory ?? {},
			months.flatMap(weekdays).map((date) => ({ date, shift: WORK, hours: 8 })),
			[]
		),
		{
			statutory_contribution_catalog: {
				FUND: {
					employee_amount:
						code === 'ZT'
							? 'return ctx.subtotals.ADDITIONAL_WAGES * 0.06;'
							: 'return ctx.subtotals.ADDITIONAL_WAGES * 0.08;',
					employer_amount:
						code === 'ZT'
							? 'const amount = ctx.subtotals.ADDITIONAL_WAGES; return amount * (amount > 4900 ? 0.07 : 0.09);'
							: 'return ctx.subtotals.ADDITIONAL_WAGES * 0.095;'
				}
			}
		}
	);
	if (extra.profile === undefined) return base;
	return {
		...base,
		employee_profile: (base.employee_profile ?? []).map((row) => ({ ...row, ...extra.profile }))
	};
};

const addBonus = (t: Kit, code: 'BONUS', amount: number, on: string) =>
	Effect.gen(function* () {
		yield* (yield* t.as(t.admin)).act({
			'adhoc_catalog_entry.create': [
				{
					entity_id: ENTITY,
					employment_id: STINT,
					catalog_code: code,
					description: 'Performance bonus',
					quantity: String(amount),
					incurred_on: PlainDate.unsafe(on)
				}
			]
		});
		yield* t.run_due();
		const { adhoc_catalog_entry } = yield* storedQuery(t, {
			adhoc_catalog_entry: { where: { catalog_code: { eq: code } }, limit: 10 }
		});
		const made = adhoc_catalog_entry.rows.find((row) => String(row.incurred_on) === on);
		assert.ok(made !== undefined, `${code} on ${on}`);
		return made.id;
	});

describe('statutory contributions on salary change and bonus amendments', () => {
	it.live(
		'a salary raise crosses the contribution tier and later revisions reverse both shares',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				yield* pay(t, '2026-02');
				const feb = yield* slip(t, '2026-02');
				const febFundEr = feb.breakdown.lines
					.filter((l) => l.code === 'FUND_EMPLOYER' && l.party === 'EMPLOYER')
					.reduce((s, l) => s + l.amount, 0);
				assert.equal(cents(febFundEr), 405);

				yield* (yield* t.as(t.admin)).act({
					'contract_terms.create': [
						{
							employment_id: STINT,
							effective_from: PlainDate.make('2026-02-01'),
							signed_on: PlainDate.make('2026-03-10'),
							rate: { amount: 5500, unit: 'MONTHLY' }
						}
					]
				});
				yield* t.run_due();
				yield* pay(t, '2026-03');
				const marBack = yield* backPayFor(t, '2026-03', '2026-02');
				assert.equal(marBack['BASIC/EMPLOYEE'], 1000);
				const mar = yield* slip(t, '2026-03');
				const marFundEe = mar.breakdown.lines
					.filter((l) => l.code === 'FUND' && l.party === 'EMPLOYEE')
					.reduce((s, l) => s + l.amount, 0);
				const marFundEr = mar.breakdown.lines
					.filter((l) => l.code === 'FUND_EMPLOYER' && l.party === 'EMPLOYER')
					.reduce((s, l) => s + l.amount, 0);
				assert.equal(cents(marFundEe), 390);
				assert.equal(cents(marFundEr), 455);

				const { contract_terms } = yield* storedQuery(t, {
					contract_terms: {
						where: { effective_from: { eq: PlainDate.make('2026-02-01') } },
						limit: 1
					}
				});
				const raiseRow = contract_terms.rows[0];
				assert.ok(raiseRow !== undefined);
				yield* (yield* t.as(t.admin)).act({
					'contract_terms.update': [
						{
							target: yield* current(t, 'contract_terms', raiseRow.id),
							set: { rate: { amount: 5000, unit: 'MONTHLY' } }
						}
					]
				});
				yield* t.run_due();
				const open = yield* amendments(t);
				assert.ok(
					open.some((row) => row.period === '2026-03' && row.payroll_run_id === null),
					'March signing month is queued for amendment'
				);

				// Month 3 (Apr) automatically carries the negative salary & statutory adjustment from March
				yield* pay(t, '2026-04');
				const carried = yield* carriedFor(t, '2026-04', '2026-03');
				assert.equal(cents(carried['BASIC/EMPLOYEE'] ?? 0), -1000);
				assert.ok(
					(carried['FUND/EMPLOYEE'] ?? 0) > 0,
					'over-withheld FUND EE is credited back to employee'
				);
				assert.ok(
					(carried['FUND_EMPLOYER/EMPLOYER'] ?? 0) < 0,
					'over-contributed FUND ER is reversed'
				);
				const apr = yield* slip(t, '2026-04');
				assert.ok(apr.net > 0);
				yield* ledgerWhole(t);
			}).pipe(
				Effect.provide(
					workspace({
						seed: rosteredPack('ZT', 'Asia/Kuala_Lumpur', 4500, ['2026-02', '2026-03', '2026-04']),
						now: '2026-02-15T02:00:00.000Z'
					})
				)
			)
	);

	it.live('reducing a paid bonus credits excess contributions on the next run', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			const bonusId = yield* addBonus(t, 'BONUS', 4000, '2026-02-15');
			yield* pay(t, '2026-02');
			const febBefore = yield* slip(t, '2026-02');
			const febFundBefore = febBefore.breakdown.lines
				.filter((l) => l.code === 'FUND' && l.party === 'EMPLOYEE')
				.reduce((s, l) => s + l.amount, 0);

			yield* (yield* t.as(t.admin)).act({
				'adhoc_catalog_entry.update': [
					{
						target: yield* current(t, 'adhoc_catalog_entry', bonusId),
						set: { quantity: '2500' }
					}
				]
			});
			yield* t.run_due();
			assert.ok(
				(yield* amendments(t)).some(
					(row) => row.period === '2026-02' && row.payroll_run_id === null
				)
			);

			yield* pay(t, '2026-03');
			const carried = yield* carriedFor(t, '2026-03', '2026-02');
			assert.equal(cents(carried['BONUS/EMPLOYEE'] ?? 0), -1500);
			assert.ok(
				(carried['FUND/EMPLOYEE'] ?? 0) > 0,
				`expected positive FUND EE refund, got ${String(carried['FUND/EMPLOYEE'])}`
			);
			assert.ok(
				(carried['FUND_EMPLOYER/EMPLOYER'] ?? 0) < 0,
				`expected negative FUND ER reversal, got ${String(carried['FUND_EMPLOYER/EMPLOYER'])}`
			);
			assert.ok(febFundBefore > 0);
			yield* ledgerWhole(t);
		}).pipe(
			Effect.provide(
				workspace({
					seed: rosteredPack('ZT', 'Asia/Kuala_Lumpur', 4500, ['2026-02', '2026-03']),
					now: '2026-02-15T02:00:00.000Z'
				})
			)
		)
	);

	it.live('under a flat rate the adjusted bonus and both shares match a clean run', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			const bonusId = yield* addBonus(t, 'BONUS', 3000, '2026-02-15');
			yield* pay(t, '2026-02');

			yield* (yield* t.as(t.admin)).act({
				'adhoc_catalog_entry.update': [
					{
						target: yield* current(t, 'adhoc_catalog_entry', bonusId),
						set: { quantity: '1000' }
					}
				]
			});
			yield* t.run_due();
			assert.ok(
				(yield* amendments(t)).some(
					(row) => row.period === '2026-02' && row.payroll_run_id === null
				)
			);

			yield* pay(t, '2026-03');
			const carried = yield* carriedFor(t, '2026-03', '2026-02');
			assert.equal(cents(carried['BONUS/EMPLOYEE'] ?? 0), -2000);
			assert.equal(cents(carried['FUND/EMPLOYEE'] ?? 0), 160);
			assert.equal(cents(carried['FUND_EMPLOYER/EMPLOYER'] ?? 0), -190);

			const amendedTotals = yield* paidInAll(t, '2026-02', '2026-03');
			yield* ledgerWhole(t);

			assert.equal(amendedTotals['BONUS/EMPLOYEE'], 1000);
			assert.equal(amendedTotals['FUND/EMPLOYEE'], -640);
			assert.equal(amendedTotals['FUND_EMPLOYER/EMPLOYER'], 760);
		}).pipe(
			Effect.provide(
				workspace({
					seed: rosteredPack('ZF', 'Asia/Singapore', 3500, ['2026-02', '2026-03'], {
						profile: { date_of_birth: '1992-05-10' },
						statutory: { residency_status: 'CITIZEN' }
					}),
					now: '2026-02-15T02:00:00.000Z'
				})
			)
		)
	);
});
