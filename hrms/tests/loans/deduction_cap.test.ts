// A law's deduction cap (`deduction_cap`): an input that takes a month's deductions past its share of the wage the
// contract agrees is refused, by the server and the form alike (`firstBreach`). Synthetic: `ZZ` given a cap; no
// statute's share is under test.
import assert from 'node:assert/strict';
import { describe, it } from '@effect/vitest';
import { PlainDate } from '@norbital-ai/fuselage';
import { TestWorkspace, type Kit } from '@norbital-ai/fuselage-cli/test';
import { Effect } from 'effect';
import { firstBreach, type DeductionCap, type StintEnd } from '../../src/lib/deduction_cap.ts';
import { idOf } from '../../src/lib/reads.ts';
import { ENTITY, lawWith, pack, packTerms, uuid, workspace } from '../kit.ts';

const NOW = '2026-08-20T02:00:00.000Z';
const EMPLOYMENT = idOf('employment', uuid(6));
const FESTIVE = 'LOAN_RECOVERY_FESTIVE_ADVANCE';

describe('the deduction cap, on rows already read', () => {
	const cap: DeductionCap = {
		share: 0.5,
		exempt_codes: ['WITHHELD'],
		raised: { share: 0.75, codes: ['HOUSING'] }
	};
	const monthly = [
		{ employment_id: 'e', effective_from: '2026-01-01', rate: { unit: 'MONTHLY', amount: 3000 } }
	];
	const input = (code: string, amount: number, on = '2026-09-10') => ({
		employment_id: 'e',
		on,
		code,
		amount
	});
	const proposed = (...inputs: ReturnType<typeof input>[]) =>
		inputs.map((one, index) => ({ index, cap, input: one }));
	const breachOf = (
		inputs: Parameters<typeof firstBreach>[0],
		terms: Parameters<typeof firstBreach>[1],
		stored: Parameters<typeof firstBreach>[2],
		ends: readonly StintEnd[] = []
	) => firstBreach(inputs, terms, stored, ends);

	it('lets a month take its share of the agreed wage and stops at the first input past it', () => {
		assert.equal(breachOf(proposed(input('LOAN', 1500)), monthly, []), undefined);
		const breach = breachOf(proposed(input('LOAN', 1000)), monthly, [input('RENT', 600)]);
		assert.deepEqual(breach && { index: breach.index, month: breach.month, ...breach.reading }, {
			index: 0,
			month: '2026-09',
			share: 0.5,
			limit: 1500,
			total: 1600,
			over: true
		});
		// another month's deductions are its own
		assert.equal(
			breachOf(proposed(input('LOAN', 1000)), monthly, [input('RENT', 600, '2026-10-01')]),
			undefined
		);
	});

	it('counts no exempt code and raises the share in a month that repays a raising one', () => {
		assert.equal(
			breachOf(proposed(input('LOAN', 1500)), monthly, [input('WITHHELD', 900)]),
			undefined
		);
		assert.equal(breachOf(proposed(input('HOUSING', 2250)), monthly, []), undefined);
		assert.equal(breachOf(proposed(input('HOUSING', 2251)), monthly, [])?.reading.limit, 2250);
	});

	it('takes the terms in force in the month, and leaves a stint paid by the day to the run', () => {
		const raised = [
			...monthly,
			{ employment_id: 'e', effective_from: '2026-09-15', rate: { unit: 'MONTHLY', amount: 4000 } }
		];
		assert.equal(breachOf(proposed(input('LOAN', 2000)), raised, []), undefined);
		const daily = [
			{ employment_id: 'e', effective_from: '2026-01-01', rate: { unit: 'DAILY', amount: 100 } }
		];
		assert.equal(breachOf(proposed(input('LOAN', 99999)), daily, []), undefined);
	});

	it('leaves the final month to the exit settlement, which the statute does not cap', () => {
		const leaving: readonly StintEnd[] = [{ employment_id: 'e', to: '2026-09-30' }];
		assert.equal(breachOf(proposed(input('LOAN', 2500)), monthly, [], leaving), undefined);
		// a month before it is still capped
		assert.equal(
			breachOf(proposed(input('LOAN', 2500, '2026-08-10')), monthly, [], leaving)?.month,
			'2026-08'
		);
	});
});

describe('an instalment past the cap', () => {
	const seed = lawWith(pack('ZZ', 'Asia/Kuala_Lumpur', packTerms(3000), {}, [], []), {
		deduction_cap: { share: 0.5, exempt_codes: [] }
	});
	/** A loan of one instalment, nested in its create as the form sends it. */
	const lend = (t: Kit, amount: string, on: string) =>
		Effect.gen(function* () {
			return yield* (yield* t.as(t.admin)).act({
				'loan_catalog_entry.create': [
					{
						entity_id: ENTITY,
						employment_id: EMPLOYMENT,
						catalog_code: FESTIVE,
						quantity: amount,
						repayment_period: { from: PlainDate.unsafe(on), to: PlainDate.unsafe(on) },
						repayments: [
							{
								entity_id: ENTITY,
								employment_id: EMPLOYMENT,
								amount,
								paid_on: PlainDate.unsafe(on)
							}
						]
					}
				]
			});
		});

	it.live(
		'is refused at the loan’s create, naming the month and the cap; one within it is made, and a second loan meets the rest',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				assert.match(
					String(yield* Effect.flip(lend(t, '1600', '2026-09-25'))),
					/2026-09.*1600\.00.*50%.*1500\.00/
				);
				assert.equal((yield* lend(t, '1000', '2026-09-25')).kind, 'committed');
				// the month already holds 1000 of its 1500: another 600 passes it, 500 meets it
				assert.match(
					String(yield* Effect.flip(lend(t, '600', '2026-09-10'))),
					/1600\.00.*1500\.00/
				);
				assert.equal((yield* lend(t, '500', '2026-09-10')).kind, 'committed');
			}).pipe(Effect.provide(workspace({ seed, now: NOW })))
	);
});
