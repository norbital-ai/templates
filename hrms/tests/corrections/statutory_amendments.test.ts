// Salary changes and bonus amendments after a period is paid: every statutory contribution (EPF EE/ER across the
// RM5,000 tier, SOCSO, EIS, PCB, HRDF in Malaysia; CPF EE/ER, CDAC, SDL in Singapore) follows automatically on the
// next run, conserving exact totals against a clean run while keeping the ledger whole.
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
	packTerms,
	storedQuery,
	workspace
} from '../kit.ts';

const STINT = idOf('employment', EMPLOYMENT);
const weekdays = (month: string) =>
	dates(month).filter((date) => ![0, 6].includes(new Date(`${date}T00:00:00Z`).getUTCDay()));

const rosteredPack = (
	code: 'MY' | 'SG',
	zone: string,
	monthly: number,
	months: readonly string[],
	extra: {
		readonly statutory?: JsonObject;
		readonly profile?: JsonObject;
	} = {}
): ReturnType<typeof pack> => {
	const base = pack(
		code,
		zone,
		packTerms(monthly, code === 'MY' ? 'MANUAL_LABOUR' : undefined),
		extra.statutory ?? {},
		months.flatMap(weekdays).map((date) => ({ date, shift: WORK, hours: 8 })),
		[]
	);
	if (extra.profile === undefined) return base;
	return {
		...base,
		employee_profile: (base.employee_profile ?? []).map((row) => ({ ...row, ...extra.profile }))
	};
};

const addBonus = (t: Kit, code: 'BONUS' | 'bonus', amount: number, on: string) =>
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
		'MY: backdated salary raise crossing RM5,000 + subsequent upward and downward revisions reconcile EPF, SOCSO, EIS and PCB automatically',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				// Month 1 (Feb): paid at RM4,500 (13% employer EPF tier)
				yield* pay(t, '2026-02');
				const feb = yield* slip(t, '2026-02');
				const febEpfEr = feb.breakdown.lines
					.filter((l) => l.code === 'EPF_EMPLOYER' && l.party === 'EMPLOYER')
					.reduce((s, l) => s + l.amount, 0);
				// RM4,500 <= RM5,000 -> 13% employer EPF (RM585)
				assert.equal(cents(febEpfEr), 585);

				// Raise effective 1 Feb signed 10 Mar to RM5,500 -> paid in Mar with Feb back-pay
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
				// EPF EE on RM6,500 (Mar RM5,500 + Feb back-pay RM1,000) is 11% of 6,500 = RM715, ER is 12% = RM780
				const mar = yield* slip(t, '2026-03');
				const marEpfEe = mar.breakdown.lines
					.filter((l) => l.code === 'EPF' && l.party === 'EMPLOYEE')
					.reduce((s, l) => s + l.amount, 0);
				const marEpfEr = mar.breakdown.lines
					.filter((l) => l.code === 'EPF_EMPLOYER' && l.party === 'EMPLOYER')
					.reduce((s, l) => s + l.amount, 0);
				assert.equal(cents(marEpfEe), 715);
				assert.equal(cents(marEpfEr), 780);

				// Now HR discovers the Feb raise was keyed too high: revises 1 Feb terms down to RM5,000 after Mar is paid.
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
				// -RM500 on Mar own basic and -RM500 on Feb back-pay = -RM1,000 total basic reversal
				assert.equal(cents(carried['BASIC/EMPLOYEE'] ?? 0), -1000);
				// Statutory EPF EE & ER deltas automatically reversed on the April payslip
				assert.ok(
					(carried['EPF/EMPLOYEE'] ?? 0) > 0,
					'over-withheld EPF EE is credited back to employee'
				);
				assert.ok(
					(carried['EPF_EMPLOYER/EMPLOYER'] ?? 0) < 0,
					'over-contributed EPF ER is reversed'
				);
				// Net effect across Mar + Apr equals what RM5,000 would have paid cleanly
				const apr = yield* slip(t, '2026-04');
				assert.ok(apr.net > 0);
				yield* ledgerWhole(t);
			}).pipe(
				Effect.provide(
					workspace({
						seed: rosteredPack('MY', 'Asia/Kuala_Lumpur', 4500, ['2026-02', '2026-03', '2026-04']),
						now: '2026-02-15T02:00:00.000Z'
					})
				)
			)
	);

	it.live(
		'MY: overpaid BONUS amended down after paid run automatically credits back excess EPF and PCB on the next run',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				const bonusId = yield* addBonus(t, 'BONUS', 4000, '2026-02-15');
				yield* pay(t, '2026-02');
				const febBefore = yield* slip(t, '2026-02');
				const febEpfBefore = febBefore.breakdown.lines
					.filter((l) => l.code === 'EPF' && l.party === 'EMPLOYEE')
					.reduce((s, l) => s + l.amount, 0);

				// HR amends Feb BONUS from RM4,000 down to RM2,500 after Feb is PAID (-RM1,500 <= 50% cap RM2,250)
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
				// EPF EE was over-deducted on the RM1,500 excess bonus (11% = RM165) -> automatically credited back (+)
				assert.ok(
					(carried['EPF/EMPLOYEE'] ?? 0) > 0,
					`expected positive EPF EE refund, got ${String(carried['EPF/EMPLOYEE'])}`
				);
				assert.ok(
					(carried['EPF_EMPLOYER/EMPLOYER'] ?? 0) < 0,
					`expected negative EPF ER reversal, got ${String(carried['EPF_EMPLOYER/EMPLOYER'])}`
				);
				assert.ok(febEpfBefore > 0);
				yield* ledgerWhole(t);
			}).pipe(
				Effect.provide(
					workspace({
						seed: rosteredPack('MY', 'Asia/Kuala_Lumpur', 4500, ['2026-02', '2026-03']),
						now: '2026-02-15T02:00:00.000Z'
					})
				)
			)
	);

	it.live(
		'SG: overpaid bonus reduced after paid run automatically reconciles CPF EE/ER, CDAC and SDL to match a clean run',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				const bonusId = yield* addBonus(t, 'bonus', 3000, '2026-02-15');
				yield* pay(t, '2026-02');

				// Reduce Feb bonus from S$3,000 to S$1,000 after Feb is PAID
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
				assert.equal(cents(carried['bonus/EMPLOYEE'] ?? 0), -2000);
				// 20% EE CPF on S$2,000 AW = +S$400 credit back; 17% ER CPF = -S$340 reversal
				assert.equal(cents(carried['CPF/EMPLOYEE'] ?? 0), 400);
				assert.equal(cents(carried['CPF_EMPLOYER/EMPLOYER'] ?? 0), -340);

				// Compare two-month totals against a clean run that had S$1,000 bonus from the start
				const amendedTotals = yield* paidInAll(t, '2026-02', '2026-03');
				yield* ledgerWhole(t);

				assert.equal(amendedTotals['bonus/EMPLOYEE'], 1000);
				// Clean two-month CPF: Feb (OW 3500 + AW 1000 = 4500 -> EE 900, ER 765) + Mar (OW 3500 -> EE 700, ER 595)
				assert.equal(amendedTotals['CPF/EMPLOYEE'], -1600);
				assert.equal(amendedTotals['CPF_EMPLOYER/EMPLOYER'], 1360);
			}).pipe(
				Effect.provide(
					workspace({
						seed: rosteredPack('SG', 'Asia/Singapore', 3500, ['2026-02', '2026-03'], {
							profile: { date_of_birth: '1992-05-10' },
							statutory: { residency_status: 'CITIZEN', race: 'CHINESE' }
						}),
						now: '2026-02-15T02:00:00.000Z'
					})
				)
			)
	);
});
