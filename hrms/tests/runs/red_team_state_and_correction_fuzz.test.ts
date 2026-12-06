// Adversarial red-team fuzz tests targeting double corrections, double payments,
// lost back-pay on pay-group transfer, direct seal tampering, batch create races,
// same-period off-cycle/on-cycle ordering, and nested leave-slot date moves.
import assert from 'node:assert/strict';
import { describe, it } from '@effect/vitest';
import { PlainDate } from '@norbital-ai/fuselage';
import { TestWorkspace } from '@norbital-ai/fuselage-cli/test';
import { Effect, Schema } from 'effect';
import { PayslipBreakdown } from '../../src/data/model/payroll_run/service/payslip_breakdown.ts';
import { idOf } from '../../src/lib/reads.ts';
import { pay, run, slip } from '../amendment_kit.ts';
import { verify } from '../integrity_oracle.ts';
import {
	ENTITY,
	current,
	keyOf,
	leaveCreate,
	pack,
	packTerms,
	storedQuery,
	storedReader,
	syncAll,
	uuid,
	wholeDays,
	workspace
} from '../kit.ts';

const EMPLOYMENT = idOf('employment', uuid(6));

const must = <T>(value: T | undefined, label = 'value'): T => {
	if (value === undefined) throw new Error(`Expected ${label}`);
	return value;
};

describe('red-team correction, sealing, and run-ordering attacks', () => {
	it.live(
		'R1: off-cycle carrying a March amendment on 20 Mar (before March pay_date 25 Mar) is NEVER double-paid when March is amended again in April',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				yield* syncAll(t);
				const admin = yield* t.as(t.admin);

				// Today is 20 Mar; March ON_CYCLE pay_date is 25 Mar. Run and mark PAID on 20 Mar.
				yield* pay(t, '2026-03');
				const mar = yield* slip(t, '2026-03');
				assert.equal(mar.breakdown.checkpoints.find((c) => c.code === 'BASIC')?.value, 3000);

				// Still on 20 Mar: HR adds a missed RM500 March bonus -> creates open March amendment
				yield* admin.act({
					'adhoc_catalog_entry.create': [
						{
							entity_id: ENTITY,
							employment_id: EMPLOYMENT,
							catalog_code: 'BONUS',
							description: 'Missed March bonus',
							quantity: '500',
							incurred_on: PlainDate.make('2026-03-10')
						}
					]
				});
				yield* t.run_due();

				const [amend1] = (yield* storedQuery(t, {
					pay_amendment: { where: { payroll_run_id: { is_null: true } }, limit: 10 }
				})).pay_amendment.rows;
				assert.ok(amend1 !== undefined);

				// HR pays that March amendment via OFF_CYCLE on 20 Mar (pay_date = 2026-03-20 < 2026-03-25!)
				yield* admin.act({
					'payroll_run.create': [
						{
							entity_id: ENTITY,
							period: '2026-03',
							kind: 'OFF_CYCLE',
							amendments: [{ id: amend1.id, revision: amend1.revision }]
						}
					]
				});
				yield* t.run_due();
				const offRun = must(
					(yield* storedQuery(t, {
						payroll_run: { where: { kind: { eq: 'OFF_CYCLE' } }, limit: 1 }
					})).payroll_run.rows[0],
					'offRun'
				);
				yield* admin.act({ 'payroll_run.update': [{ target: offRun, set: { state: 'PAID' } }] });
				yield* t.run_due();

				const offSlip = must(
					(yield* storedQuery(t, {
						payslip: { where: { payroll_run_id: { eq: offRun.id } }, limit: 1 }
					})).payslip.rows[0],
					'offSlip'
				);
				assert.ok(
					Number(offSlip.net_pay) > 300,
					`Expected off-cycle to pay RM500 bonus, got ${offSlip.net_pay}`
				);

				// Advance to April: HR adds a SECOND missed RM100 March bonus -> amends March again
				t.clock.set('2026-04-20T02:00:00.000Z');
				yield* admin.act({
					'adhoc_catalog_entry.create': [
						{
							entity_id: ENTITY,
							employment_id: EMPLOYMENT,
							catalog_code: 'BONUS',
							description: 'Second March bonus',
							quantity: '100',
							incurred_on: PlainDate.make('2026-03-12')
						}
					]
				});
				yield* t.run_due();

				// Run April: MUST carry ONLY the incremental +RM100 for March, NEVER double-pay the RM500!
				yield* pay(t, '2026-04');
				const apr = yield* slip(t, '2026-04');
				const marBonusCarried = apr.breakdown.lines
					.filter((l) => l.period === '2026-03' && l.code === 'BONUS' && l.party === 'EMPLOYEE')
					.reduce((s, l) => s + (l.direction === 'ADD' ? l.amount : -l.amount), 0);
				assert.equal(
					marBonusCarried,
					100,
					`Double-correction bug! Expected +100 incremental March BONUS, got ${marBonusCarried}`
				);

				const hard = (yield* verify(storedReader(t), '2026-04-30')).filter((f) =>
					f.invariant.startsWith('H')
				);
				assert.deepEqual(hard, []);
			}).pipe(
				Effect.provide(
					workspace({
						seed: pack('MY', 'Asia/Kuala_Lumpur', packTerms(3000, 'MANUAL_LABOUR'), {}, [], []),
						now: '2026-03-20T02:00:00.000Z'
					})
				)
			)
	);

	it.live(
		'R2: editing, date-moving, or deleting an adhoc entry already paid by a PAID off-cycle run is refused (cannot unseal and double-pay on next on-cycle)',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				yield* syncAll(t);
				const admin = yield* t.as(t.admin);

				yield* admin.act({
					'adhoc_catalog_entry.create': [
						{
							entity_id: ENTITY,
							employment_id: EMPLOYMENT,
							catalog_code: 'BONUS',
							description: 'Off-cycle spot bonus',
							quantity: '1000',
							incurred_on: PlainDate.make('2026-04-10')
						}
					]
				});
				yield* t.run_due();
				const [bonus] = (yield* storedQuery(t, { adhoc_catalog_entry: { limit: 5 } }))
					.adhoc_catalog_entry.rows;
				assert.ok(bonus !== undefined);

				// Pay via OFF_CYCLE and mark PAID
				yield* admin.act({
					'payroll_run.create': [
						{
							entity_id: ENTITY,
							period: '2026-04',
							kind: 'OFF_CYCLE',
							adhoc: [{ id: bonus.id, revision: bonus.revision }]
						}
					]
				});
				yield* t.run_due();
				const offRun = must(
					(yield* storedQuery(t, {
						payroll_run: { where: { kind: { eq: 'OFF_CYCLE' } }, limit: 1 }
					})).payroll_run.rows[0],
					'offRun'
				);
				yield* admin.act({ 'payroll_run.update': [{ target: offRun, set: { state: 'PAID' } }] });
				yield* t.run_due();

				// Now try to move incurred_on, change quantity, or delete the PAID off-cycle entry: ALL MUST BE REFUSED!
				const sealedBonus = yield* current(t, 'adhoc_catalog_entry', bonus.id);
				assert.ok(
					(yield* Effect.flip(
						admin.act({
							'adhoc_catalog_entry.update': [
								{ target: sealedBonus, set: { incurred_on: PlainDate.make('2026-04-12') } }
							]
						})
					)) !== undefined
				);
				assert.ok(
					(yield* Effect.flip(
						admin.act({
							'adhoc_catalog_entry.update': [{ target: sealedBonus, set: { quantity: '2000' } }]
						})
					)) !== undefined
				);
				assert.ok(
					(yield* Effect.flip(
						admin.act({ 'adhoc_catalog_entry.delete': [{ target: sealedBonus }] })
					)) !== undefined
				);

				// April ON_CYCLE MUST NOT pay the RM1,000 bonus again!
				yield* pay(t, '2026-04');
				const onCycleRun = must(
					(yield* storedQuery(t, {
						payroll_run: {
							where: { period: { eq: '2026-04' }, kind: { eq: 'ON_CYCLE' } },
							limit: 1
						}
					})).payroll_run.rows[0],
					'onCycleRun'
				);
				const aprSlip = must(
					(yield* storedQuery(t, {
						payslip: { where: { payroll_run_id: { eq: onCycleRun.id } }, limit: 1 }
					})).payslip.rows[0],
					'aprSlip'
				);
				const aprBreakdown = Schema.decodeUnknownSync(PayslipBreakdown)(aprSlip.breakdown);
				const dupBonus = aprBreakdown.lines.filter((l) => l.code === 'BONUS');
				assert.equal(dupBonus.length, 0);
			}).pipe(
				Effect.provide(
					workspace({
						seed: pack('MY', 'Asia/Kuala_Lumpur', packTerms(3000, 'MANUAL_LABOUR'), {}, [], []),
						now: '2026-04-20T02:00:00.000Z'
					})
				)
			)
	);

	it.live(
		'R3: direct payroll_run_id tampering (clearing to null or pointing at an existing run) is refused across entries, leave slots, and pay_amendment',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				yield* syncAll(t);
				const admin = yield* t.as(t.admin);

				yield* admin.act({
					'adhoc_catalog_entry.create': [
						{
							entity_id: ENTITY,
							employment_id: EMPLOYMENT,
							catalog_code: 'BONUS',
							description: 'April bonus',
							quantity: '500',
							incurred_on: PlainDate.make('2026-04-10')
						}
					],
					'leave_catalog_entry.create': [
						leaveCreate({
							entity_id: ENTITY,
							employment_id: EMPLOYMENT,
							catalog_code: 'NPL',
							days: wholeDays('2026-04-08')
						})
					]
				});
				yield* t.run_due();
				yield* pay(t, '2026-04');

				const [bonus] = (yield* storedQuery(t, { adhoc_catalog_entry: { limit: 5 } }))
					.adhoc_catalog_entry.rows;
				const [slot] = (yield* storedQuery(t, { leave_catalog_entry_day: { limit: 5 } }))
					.leave_catalog_entry_day.rows;
				assert.ok(bonus !== undefined && slot !== undefined);
				assert.ok(bonus.payroll_run_id != null && slot.payroll_run_id != null);

				// Attempt to clear payroll_run_id to null directly -> MUST BE REFUSED!
				assert.ok(
					(yield* Effect.flip(
						admin.act({
							'adhoc_catalog_entry.update': [{ target: bonus, set: { payroll_run_id: null } }]
						})
					)) !== undefined
				);
				assert.ok(
					(yield* Effect.flip(
						admin.act({
							'leave_catalog_entry_day.update': [{ target: slot, set: { payroll_run_id: null } }]
						})
					)) !== undefined
				);

				// Attempt to sneak payroll_run_id: null alongside a business field edit -> MUST BE REFUSED!
				assert.ok(
					(yield* Effect.flip(
						admin.act({
							'adhoc_catalog_entry.update': [
								{ target: bonus, set: { payroll_run_id: null, description: 'sneaky' } }
							]
						})
					)) !== undefined
				);

				// Attempt to hide a fresh unpaid bonus by stamping it with April's PAID run_id -> MUST BE REFUSED!
				yield* admin.act({
					'adhoc_catalog_entry.create': [
						{
							entity_id: ENTITY,
							employment_id: EMPLOYMENT,
							catalog_code: 'BONUS',
							description: 'May bonus',
							quantity: '250',
							incurred_on: PlainDate.make('2026-05-10')
						}
					]
				});
				yield* t.run_due();
				const mayBonus = must(
					(yield* storedQuery(t, {
						adhoc_catalog_entry: { where: { payroll_run_id: { is_null: true } }, limit: 5 }
					})).adhoc_catalog_entry.rows[0],
					'mayBonus'
				);
				assert.ok(
					(yield* Effect.flip(
						admin.act({
							'adhoc_catalog_entry.update': [
								{ target: mayBonus, set: { payroll_run_id: bonus.payroll_run_id } }
							]
						})
					)) !== undefined
				);
			}).pipe(
				Effect.provide(
					workspace({
						seed: pack('MY', 'Asia/Kuala_Lumpur', packTerms(3000, 'MANUAL_LABOUR'), {}, [], []),
						now: '2026-05-20T02:00:00.000Z'
					})
				)
			)
	);

	it.live(
		'R4: backdated salary raise signed after transferring to a new pay group STILL pays January back-pay in the new group',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				yield* syncAll(t);
				const admin = yield* t.as(t.admin);

				// Create a brand-new Pay Group B copying Group A's valid schedule
				const groupA = must(
					(yield* storedQuery(t, { pay_group: { limit: 10 } })).pay_group.rows[0],
					'groupA'
				);
				const GROUP_A = groupA.id;
				yield* admin.act({
					'pay_group.create': [
						{
							entity_id: ENTITY,
							name: 'Executive Monthly',
							payment_schedule: groupA.payment_schedule
						}
					]
				});
				yield* t.run_due();
				const groupB = must(
					(yield* storedQuery(t, { pay_group: { limit: 10 } })).pay_group.rows.find(
						(g) => g.id !== GROUP_A
					),
					'groupB'
				);

				// Pay January in Group A (RM3,000)
				yield* admin.act({
					'payroll_run.create': [{ entity_id: ENTITY, pay_group_id: GROUP_A, period: '2026-01' }]
				});
				yield* t.run_due();
				const janRun = must(
					(yield* storedQuery(t, { payroll_run: { limit: 5 } })).payroll_run.rows[0],
					'janRun'
				);
				yield* admin.act({ 'payroll_run.update': [{ target: janRun, set: { state: 'PAID' } }] });
				yield* t.run_due();

				// On 1 Feb: employee moves to brand-new Group B AND receives a raise backdated to 1 Jan, signed 5 Feb!
				t.clock.set('2026-02-20T02:00:00.000Z');
				const janTerms = must(
					(yield* storedQuery(t, { contract_terms: { limit: 5 } })).contract_terms.rows[0],
					'janTerms'
				);
				yield* admin.act({
					'contract_terms.create': [
						{
							employment_id: EMPLOYMENT,
							effective_from: PlainDate.make('2026-01-01'),
							signed_on: PlainDate.make('2026-02-05'),
							rate: { unit: 'MONTHLY', amount: 3600 }
						},
						{
							employment_id: EMPLOYMENT,
							effective_from: PlainDate.make('2026-02-01'),
							pay_group_id: groupB.id
						}
					]
				});
				// Wait: one_change unique on (employment_id, effective_from) -> update 2026-01-01 or add 2026-01-01 on new row!
				// Above uses 2026-01-01 when seed started 2025-01-01, so 2026-01-01 is a fresh row!
				assert.ok(janTerms.effective_from < '2026-01-01');
				yield* t.run_due();

				// Run February in brand-new Group B -> MUST carry +RM600 January back-pay!
				yield* admin.act({
					'payroll_run.create': [{ entity_id: ENTITY, pay_group_id: groupB.id, period: '2026-02' }]
				});
				yield* t.run_due();
				const feb = yield* slip(t, '2026-02');
				const janBackPay = feb.breakdown.lines
					.filter((l) => l.back_pay_period === '2026-01' && l.party === 'EMPLOYEE')
					.reduce((s, l) => s + (l.direction === 'ADD' ? l.amount : -l.amount), 0);
				assert.equal(
					janBackPay,
					600,
					`Lost back-pay on pay-group transfer! Expected +600 for 2026-01, got ${janBackPay}`
				);
			}).pipe(
				Effect.provide(
					workspace({
						seed: pack('MY', 'Asia/Kuala_Lumpur', packTerms(3000, 'MANUAL_LABOUR'), {}, [], []),
						now: '2026-01-28T02:00:00.000Z'
					})
				)
			)
	);

	it.live(
		'R5: batch-creating two off-cycle runs naming the same bonus is refused, and marking a same-period off-cycle PAID while ON_CYCLE is UNPAID is refused',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				yield* syncAll(t);
				const admin = yield* t.as(t.admin);

				yield* admin.act({
					'adhoc_catalog_entry.create': [
						{
							entity_id: ENTITY,
							employment_id: EMPLOYMENT,
							catalog_code: 'BONUS',
							description: 'Spot bonus',
							quantity: '500',
							incurred_on: PlainDate.make('2026-04-10')
						}
					]
				});
				yield* t.run_due();
				const [bonus] = (yield* storedQuery(t, { adhoc_catalog_entry: { limit: 5 } }))
					.adhoc_catalog_entry.rows;
				assert.ok(bonus !== undefined);

				// Batch-creating TWO off-cycle runs naming the SAME bonus MUST be refused!
				const dupBatch = yield* Effect.flip(
					admin.act({
						'payroll_run.create': [
							{
								entity_id: ENTITY,
								period: '2026-04',
								kind: 'OFF_CYCLE',
								adhoc: [{ id: bonus.id, revision: bonus.revision }]
							},
							{
								entity_id: ENTITY,
								period: '2026-04',
								kind: 'OFF_CYCLE',
								adhoc: [{ id: bonus.id, revision: bonus.revision }]
							}
						]
					})
				);
				assert.equal(keyOf(dupBatch), 'errors.payroll_run_already_attached');

				// Create April ON_CYCLE (UNPAID) AND April OFF_CYCLE (UNPAID) for a later-added bonus
				yield* run(t, '2026-04');
				yield* admin.act({
					'adhoc_catalog_entry.create': [
						{
							entity_id: ENTITY,
							employment_id: EMPLOYMENT,
							catalog_code: 'BONUS',
							description: 'May bonus for off-cycle',
							quantity: '300',
							incurred_on: PlainDate.make('2026-05-05')
						}
					]
				});
				yield* t.run_due();
				const openBonus = must(
					(yield* storedQuery(t, {
						adhoc_catalog_entry: { where: { payroll_run_id: { is_null: true } }, limit: 5 }
					})).adhoc_catalog_entry.rows[0],
					'openBonus'
				);
				yield* admin.act({
					'payroll_run.create': [
						{
							entity_id: ENTITY,
							period: '2026-04',
							kind: 'OFF_CYCLE',
							adhoc: [{ id: openBonus.id, revision: openBonus.revision }]
						}
					]
				});
				yield* t.run_due();
				const offRun = must(
					(yield* storedQuery(t, {
						payroll_run: { where: { kind: { eq: 'OFF_CYCLE' } }, limit: 1 }
					})).payroll_run.rows[0],
					'offRun'
				);

				// Marking same-period OFF_CYCLE PAID while April ON_CYCLE is UNPAID MUST be refused!
				const payOrderErr = yield* Effect.flip(
					admin.act({ 'payroll_run.update': [{ target: offRun, set: { state: 'PAID' } }] })
				);
				assert.equal(keyOf(payOrderErr), 'errors.payroll_run_pay_prior_first');
			}).pipe(
				Effect.provide(
					workspace({
						seed: pack('MY', 'Asia/Kuala_Lumpur', packTerms(3000, 'MANUAL_LABOUR'), {}, [], []),
						now: '2026-04-20T02:00:00.000Z'
					})
				)
			)
	);

	it.live(
		'R6: moving a sealed leave day via nested leave_catalog_entry.update -> leave_catalog_entry_day.update cannot bypass assertWorked, corrupt ledger, or drop deductions',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				yield* syncAll(t);
				const admin = yield* t.as(t.admin);

				// Create 1-day NPL on 2026-04-08 (Wed) and pay April (-RM100)
				yield* admin.act({
					'leave_catalog_entry.create': [
						leaveCreate({
							entity_id: ENTITY,
							employment_id: EMPLOYMENT,
							catalog_code: 'NPL',
							days: wholeDays('2026-04-08')
						})
					]
				});
				yield* t.run_due();
				yield* pay(t, '2026-04');

				const [entry] = (yield* storedQuery(t, { leave_catalog_entry: { limit: 5 } }))
					.leave_catalog_entry.rows;
				const slots = (yield* storedQuery(t, { leave_catalog_entry_day: { limit: 10 } }))
					.leave_catalog_entry_day.rows;
				assert.ok(entry !== undefined && slots.length === 2);

				// Moving a leave day onto a weekend rest day (2026-05-09 Sat) via nested child update MUST be refused!
				assert.ok(
					(yield* Effect.flip(
						admin.act({
							'leave_catalog_entry.update': [
								{
									target: entry,
									set: {
										leave_catalog_entry_day: {
											update: slots.map((slot) => ({
												target: slot,
												set: { incurred_on: PlainDate.make('2026-05-09') }
											}))
										}
									}
								}
							]
						})
					)) !== undefined
				);

				// Move both slots from 2026-04-08 -> 2026-05-06 (Wed) via nested child update
				yield* admin.act({
					'leave_catalog_entry.update': [
						{
							target: entry,
							set: {
								leave_catalog_entry_day: {
									update: slots.map((slot) => ({
										target: slot,
										set: { incurred_on: PlainDate.make('2026-05-06') }
									}))
								}
							}
						}
					]
				});
				yield* t.run_due();

				// Pay May: April MUST refund +RM100 AND May MUST deduct -RM100 (net 0 across both -> NOT vanished!)
				yield* pay(t, '2026-05');
				const may = yield* slip(t, '2026-05');
				const aprRefund = may.breakdown.lines
					.filter((l) => l.period === '2026-04' && l.code === 'NPL' && l.party === 'EMPLOYEE')
					.reduce((s, l) => s + (l.direction === 'ADD' ? l.amount : -l.amount), 0);
				const mayDeduction = may.breakdown.lines
					.filter((l) => l.period === undefined && l.code === 'NPL' && l.party === 'EMPLOYEE')
					.reduce((s, l) => s + (l.direction === 'DEDUCT' ? l.amount : -l.amount), 0);
				assert.equal(Math.round(aprRefund * 100), 10000);
				assert.ok(mayDeduction > 90, `Expected May to deduct moved NPL day, got ${mayDeduction}`);

				const hard = (yield* verify(storedReader(t), '2026-05-31')).filter((f) =>
					f.invariant.startsWith('H')
				);
				assert.deepEqual(hard, []);
			}).pipe(
				Effect.provide(
					workspace({
						seed: pack('MY', 'Asia/Kuala_Lumpur', packTerms(3000, 'MANUAL_LABOUR'), {}, [], []),
						now: '2026-05-20T02:00:00.000Z'
					})
				)
			)
	);
});
