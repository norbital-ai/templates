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
import {
	ENTITY,
	current,
	lawWith,
	pack,
	packTerms,
	stintOf,
	storedQuery,
	uuid,
	workspace
} from '../kit.ts';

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

	it('keeps the rate through a later row that changes another term, until a row takes it away', () => {
		// a terms row is a patch: one that moves the person's job or pay group leaves their rate as it was
		const patched = [
			...monthly,
			{ employment_id: 'e', effective_from: '2026-09-01', rate: null, clears: null }
		];
		assert.equal(breachOf(proposed(input('LOAN', 1501)), patched, [])?.reading.limit, 1500);
		// one that takes the rate away agrees no month: the run meets the cap on what it pays
		const cleared = [
			...monthly,
			{ employment_id: 'e', effective_from: '2026-09-01', rate: null, clears: ['rate'] }
		];
		assert.equal(breachOf(proposed(input('LOAN', 99999)), cleared, []), undefined);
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

	it('holds the final month to the cap where the law caps the final pay', () => {
		const leaving: readonly StintEnd[] = [{ employment_id: 'e', to: '2026-09-30' }];
		const capped = [
			{ index: 0, cap: { ...cap, final_pay: 'capped' as const }, input: input('LOAN', 2500) }
		];
		assert.equal(breachOf(capped, monthly, [], leaving)?.month, '2026-09');
		const exempt = [
			{ index: 0, cap: { ...cap, final_pay: 'exempt' as const }, input: input('LOAN', 2500) }
		];
		assert.equal(breachOf(exempt, monthly, [], leaving), undefined);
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

// What each input is judged on is the month as the write leaves it (`as_of: 'act'`): a schedule replaced in one write,
// an edit beside a new instalment, a loan moved to another code, the stint's last day set in the same write. An ad hoc
// row that deducts counts whatever unit it was keyed in. Synthetic: `ZZ` given a cap, a raised share for one loan code
// and a deducting ad hoc row of its own.
describe('the cap, as the write leaves the month', () => {
	const HOUSING = 'APPROVED_HOUSING_LOAN';
	const WITHHELD = 'ZAKAT';
	const seed = lawWith(pack('ZZ', 'Asia/Kuala_Lumpur', packTerms(3000), {}, [], []), {
		deduction_cap: {
			share: 0.5,
			exempt_codes: [],
			raised: { share: 0.75, codes: [HOUSING] }
		},
		loan_catalog: { [HOUSING]: { lookup: {}, subtotal: 'NET', description: 'A housing loan.' } },
		adhoc_catalog: {
			[WITHHELD]: {
				lookup: {},
				off_cycle_eligible: false,
				subtotal: 'NET',
				eligibility: 'return ctx.entry.quantity > 0;',
				conversion: 'return ctx.entry.quantity;',
				direction: 'DEDUCT',
				party: 'EMPLOYEE',
				description: 'A deduction at the amount entered.'
			}
		}
	});
	const admin = (t: Kit) => t.as(t.admin);
	/** A loan of one instalment, nested in its create as the form sends it. */
	const lend = (t: Kit, code: string, amount: string, on: string) =>
		Effect.flatMap(admin(t), (caller) =>
			caller.act({
				'loan_catalog_entry.create': [
					{
						entity_id: ENTITY,
						employment_id: EMPLOYMENT,
						catalog_code: code,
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
			})
		);
	const instalments = (t: Kit) =>
		storedQuery(t, {
			loan_catalog_entry_repayment: {
				fields: ['id', 'revision', 'loan_id', 'amount', 'paid_on'],
				limit: 100
			}
		}).pipe(Effect.map(({ loan_catalog_entry_repayment }) => loan_catalog_entry_repayment.rows));
	const keyed = (t: Kit, unit: 'DAY' | 'HOUR' | 'MONEY', quantity: string) =>
		Effect.flatMap(admin(t), (caller) =>
			caller.act({
				'adhoc_catalog_entry.create': [
					{
						entity_id: ENTITY,
						employment_id: EMPLOYMENT,
						catalog_code: WITHHELD,
						description: 'Withheld',
						quantity,
						unit,
						incurred_on: PlainDate.make('2026-09-10')
					}
				]
			})
		);
	const PAST = /1600\.00.*1500\.00/;

	it.live('counts an ad hoc deduction whatever unit it is keyed in', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			assert.match(String(yield* Effect.flip(keyed(t, 'DAY', '1600'))), PAST);
			assert.equal((yield* keyed(t, 'MONEY', '1000')).kind, 'committed');
			assert.match(String(yield* Effect.flip(keyed(t, 'HOUR', '600'))), PAST);
		}).pipe(Effect.provide(workspace({ seed, now: NOW })))
	);

	it.live(
		'judges a schedule replaced in one write once, and an edit beside a new instalment together',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				assert.equal((yield* lend(t, FESTIVE, '1500', '2026-09-25')).kind, 'committed');
				const [held] = yield* instalments(t);
				assert.ok(held !== undefined);
				// the month's whole share, deleted and keyed again in one write: it was never taken twice
				assert.equal(
					(yield* (yield* admin(t)).act({
						'loan_catalog_entry_repayment.delete': [{ target: held }],
						'loan_catalog_entry_repayment.create': [
							{
								entity_id: ENTITY,
								employment_id: EMPLOYMENT,
								loan_id: held.loan_id,
								amount: '1500',
								paid_on: PlainDate.make('2026-09-10')
							}
						]
					})).kind,
					'committed'
				);
				const [kept] = yield* instalments(t);
				assert.ok(kept !== undefined);
				// lowered to 500, the month has 1000 to spare: raised to 1000 beside 600 more in one write, it passes the cap
				yield* (yield* admin(t)).act({
					'loan_catalog_entry_repayment.update': [{ target: kept, set: { amount: '500' } }]
				});
				const raise = (amount: string, beside: string) =>
					Effect.gen(function* () {
						const target = yield* current(t, 'loan_catalog_entry_repayment', kept.id);
						return yield* (yield* admin(t)).act({
							'loan_catalog_entry_repayment.update': [{ target, set: { amount } }],
							'loan_catalog_entry_repayment.create': [
								{
									entity_id: ENTITY,
									employment_id: EMPLOYMENT,
									loan_id: kept.loan_id,
									amount: beside,
									paid_on: PlainDate.make('2026-09-01')
								}
							]
						});
					});
				assert.match(String(yield* Effect.flip(raise('1000', '600'))), PAST);
				assert.equal((yield* raise('1000', '500')).kind, 'committed');
			}).pipe(Effect.provide(workspace({ seed, now: NOW })))
	);

	it.live('holds a loan moved to another code to that code’s cap', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			// a housing loan's month may take three quarters of the wage
			assert.equal((yield* lend(t, HOUSING, '2000', '2026-09-25')).kind, 'committed');
			const [held] = yield* instalments(t);
			assert.ok(held !== undefined);
			const move = (catalog_code: string) =>
				Effect.gen(function* () {
					const target = yield* current(t, 'loan_catalog_entry', held.loan_id);
					return yield* (yield* admin(t)).act({
						'loan_catalog_entry.update': [{ target, set: { catalog_code } }]
					});
				});
			assert.match(String(yield* Effect.flip(move(FESTIVE))), /2000\.00.*1500\.00/);
			// the instalment lowered in the same write, the move stands
			const target = yield* current(t, 'loan_catalog_entry', held.loan_id);
			assert.equal(
				(yield* (yield* admin(t)).act({
					'loan_catalog_entry.update': [{ target, set: { catalog_code: FESTIVE } }],
					'loan_catalog_entry_repayment.update': [{ target: held, set: { amount: '1500' } }]
				})).kind,
				'committed'
			);
		}).pipe(Effect.provide(workspace({ seed, now: NOW })))
	);

	it.live('leaves the final settlement written with the stint’s last day to final pay', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			assert.match(String(yield* Effect.flip(lend(t, FESTIVE, '2500', '2026-09-30'))), /1500\.00/);
			const stint = yield* stintOf(t);
			const ended = yield* Effect.flatMap(admin(t), (caller) =>
				caller.act({
					'employment.update': [
						{
							target: { id: stint.id, revision: stint.revision },
							set: {
								effective_range: {
									from: stint.effective_range.from,
									to: PlainDate.make('2026-09-30')
								},
								ending: {
									kind: 'exit',
									ground: 'RESIGNATION',
									encash_leave: true,
									reason: 'Resignation'
								}
							}
						}
					],
					'loan_catalog_entry.create': [
						{
							entity_id: ENTITY,
							employment_id: EMPLOYMENT,
							catalog_code: FESTIVE,
							quantity: '2500',
							repayment_period: {
								from: PlainDate.make('2026-09-30'),
								to: PlainDate.make('2026-09-30')
							},
							repayments: [
								{
									entity_id: ENTITY,
									employment_id: EMPLOYMENT,
									amount: '2500',
									paid_on: PlainDate.make('2026-09-30')
								}
							]
						}
					]
				})
			);
			assert.equal(ended.kind, 'committed');
			assert.equal((yield* instalments(t)).length, 1);
		}).pipe(Effect.provide(workspace({ seed, now: NOW })))
	);
});
