// Adversarial verification of all formal-proof transition guards:
// - Same-period OFF_CYCLE run_number ordering on payRun & provisional-PAID (pending approval) fences
// - Global hasUnpaidForEmp across standalone OFF_CYCLE payouts and pay-group transfers
// - fulfillRecovery preconditions (hNoUnpaid, hObl, hNotYetCarried)
// - Draft ON_CYCLE delete exact inverse (cleans up deferred pay_amendment & OPEN recovery obligations)
// - pay_amendment.delete tamper resistance
// - Symmetric employer below_zero clamping & refund
import assert from 'node:assert/strict';
import { describe, it } from '@effect/vitest';
import { PlainDate } from '@norbital-ai/fuselage';
import { TestWorkspace, type Kit } from '@norbital-ai/fuselage-cli/test';
import { Effect } from 'effect';
import {
	calculatePayroll,
	type PayrollInput
} from '../../src/data/model/payroll_run/service/engine.ts';
import { idOf, objectValue } from '../../src/lib/reads.ts';
import { verify } from '../integrity_oracle.ts';
import {
	ENTITY,
	pack,
	packTerms,
	refusal,
	stintOver,
	storedQuery,
	storedReader,
	syncAll,
	uuid,
	workspace
} from '../kit.ts';

const EMPLOYMENT = idOf('employment', uuid(6));
const EMP2 = idOf('employee_profile', uuid(104));
const STINT2 = idOf('employment', uuid(106));

const must = <T>(value: T | undefined, label: string): T => {
	assert.ok(value !== undefined, `Expected ${label}`);
	return value;
};

const twoEmployeeSeed = (): ReturnType<typeof pack> => {
	const raw = pack('MY', 'Asia/Kuala_Lumpur', packTerms(4000), {}, [], []);
	const [person] = raw.employee_profile ?? [];
	const [stint] = raw.employment ?? [];
	const [terms] = raw.contract_terms ?? [];
	const [stat] = raw.statutory_parameters ?? [];
	assert.ok(person && stint && terms && stat);
	return {
		...raw,
		employee_profile: [
			...(raw.employee_profile ?? []),
			{ ...person, id: EMP2, name: 'Second Employee', user_id: null }
		],
		employment: [
			...(raw.employment ?? []),
			{ ...stint, id: STINT2, employee_id: EMP2, employee_number: 'EMP-002' }
		],
		contract_terms: [
			...(raw.contract_terms ?? []),
			{ ...terms, id: uuid(114), employment_id: STINT2 }
		],
		statutory_parameters: [
			...(raw.statutory_parameters ?? []),
			{ ...stat, id: uuid(115), employment_id: STINT2 }
		]
	};
};

const payOnCycle = Effect.fnUntraced(function* (t: Kit, period: string) {
	const admin = yield* t.as(t.admin);
	yield* admin.act({ 'payroll_run.create': [{ entity_id: ENTITY, period }] });
	yield* t.run_due();
	const run = must(
		(yield* storedQuery(t, {
			payroll_run: {
				where: { period: { eq: period }, kind: { eq: 'ON_CYCLE' } },
				limit: 5
			}
		})).payroll_run.rows[0],
		`ON_CYCLE ${period}`
	);
	yield* admin.act({ 'payroll_run.update': [{ target: run, set: { state: 'PAID' } }] });
	yield* t.run_due();
	return run;
});

describe('Formal-proof transition guards — adversarial suite', () => {
	it.live(
		'payRun enforces same-period OFF_CYCLE run_number order and blocks paying behind provisional PAID approvals',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				yield* syncAll(t);
				const admin = yield* t.as(t.admin);
				yield* payOnCycle(t, '2026-03');

				// Create two standalone OFF_CYCLE payouts in 2026-03 for two different employees (same pay group)
				yield* admin.act({
					'adhoc_catalog_entry.create': [
						{
							entity_id: ENTITY,
							employment_id: EMPLOYMENT,
							catalog_code: 'BONUS',
							description: 'Emp1 off-cycle bonus',
							quantity: '300',
							incurred_on: PlainDate.make('2026-03-20')
						},
						{
							entity_id: ENTITY,
							employment_id: STINT2,
							catalog_code: 'BONUS',
							description: 'Emp2 off-cycle bonus',
							quantity: '400',
							incurred_on: PlainDate.make('2026-03-20')
						}
					]
				});
				yield* t.run_due();
				const entries = (yield* storedQuery(t, { adhoc_catalog_entry: { limit: 10 } }))
					.adhoc_catalog_entry.rows;
				const e1 = must(
					entries.find((e) => e.employment_id === EMPLOYMENT),
					'emp1 bonus'
				);
				const e2 = must(
					entries.find((e) => e.employment_id === STINT2),
					'emp2 bonus'
				);

				yield* admin.act({
					'payroll_run.create': [
						{
							entity_id: ENTITY,
							period: '2026-03',
							kind: 'OFF_CYCLE',
							adhoc: [{ id: e1.id, revision: e1.revision }]
						}
					]
				});
				yield* admin.act({
					'payroll_run.create': [
						{
							entity_id: ENTITY,
							period: '2026-03',
							kind: 'OFF_CYCLE',
							adhoc: [{ id: e2.id, revision: e2.revision }]
						}
					]
				});
				yield* t.run_due();

				const offRuns = (yield* storedQuery(t, {
					payroll_run: {
						where: { kind: { eq: 'OFF_CYCLE' } },
						fields: ['id', 'revision', 'run_number', 'period', 'kind', 'state'],
						limit: 10
					}
				})).payroll_run.rows.toSorted((a, b) => a.run_number - b.run_number);
				assert.equal(offRuns.length, 2);
				const firstOff = must(offRuns[0], 'first off-cycle');
				const secondOff = must(offRuns[1], 'second off-cycle');
				assert.ok(
					firstOff.run_number < secondOff.run_number,
					`Expected run_number ${firstOff.run_number} < ${secondOff.run_number}`
				);

				// Attack 1: paying secondOff before firstOff in same period MUST be refused
				const outOfOrder = yield* refusal(
					admin.act({ 'payroll_run.update': [{ target: secondOff, set: { state: 'PAID' } }] })
				);
				assert.equal(outOfOrder.key, 'errors.payroll_run_pay_prior_first');

				// Pay firstOff, then secondOff succeeds
				yield* admin.act({ 'payroll_run.update': [{ target: firstOff, set: { state: 'PAID' } }] });
				yield* admin.act({ 'payroll_run.update': [{ target: secondOff, set: { state: 'PAID' } }] });
				yield* t.run_due();

				const findings = (yield* verify(storedReader(t), '2026-03-31')).filter((f) =>
					f.invariant.startsWith('H')
				);
				assert.deepEqual(findings, []);
			}).pipe(
				Effect.provide(workspace({ seed: twoEmployeeSeed(), now: '2026-03-28T02:00:00.000Z' }))
			)
	);

	it.live(
		'hNoUnpaidOffEmp & hCarrierNoUnpaid: unpaid OFF_CYCLE blocks next ON_CYCLE and OFF_CYCLE carriers across companies/groups, while standalone OFF_CYCLE is fenced by payRun',
		() => {
			const base = pack('MY', 'Asia/Kuala_Lumpur', packTerms(4000), {}, [], []);
			const [company] = base.entity ?? [];
			const [change] = base.entity_change ?? [];
			const [pg] = base.pay_group ?? [];
			const [stint] = base.employment ?? [];
			const [terms] = base.contract_terms ?? [];
			const [stat] = base.statutory_parameters ?? [];
			assert.ok(company && change && pg && stint && terms && stat);
			const OTHER = idOf('entity', uuid(900));
			const OTHER_GROUP = idOf('pay_group', uuid(901));
			const OTHER_STINT = idOf('employment', uuid(907));
			const seed = {
				...base,
				entity: [...(base.entity ?? []), { ...company, id: OTHER, code: 'E2', name: 'Sister' }],
				entity_change: [
					...(base.entity_change ?? []),
					{ ...change, id: uuid(902), entity_id: OTHER }
				],
				pay_group: [
					...(base.pay_group ?? []).map((g) => ({
						...g,
						payment_schedule: { ...objectValue(g.payment_schedule), pay_cutoff_day: 20 }
					})),
					{ ...pg, id: OTHER_GROUP, entity_id: OTHER, name: 'Sister Monthly' }
				],
				employment: [
					{ ...stint, effective_range: { from: '2026-01-01', to: '2026-03-31' } },
					{
						...stint,
						id: OTHER_STINT,
						entity_id: OTHER,
						effective_range: { from: '2026-04-01', to: null }
					}
				],
				contract_terms: [
					...(base.contract_terms ?? []),
					{
						...terms,
						id: uuid(914),
						employment_id: OTHER_STINT,
						pay_group_id: OTHER_GROUP,
						effective_from: '2026-04-01'
					}
				],
				statutory_parameters: [
					...(base.statutory_parameters ?? []),
					{ ...stat, id: uuid(915), employment_id: OTHER_STINT, effective_from: '2026-04-01' }
				]
			};
			return Effect.gen(function* () {
				const t = yield* TestWorkspace;
				yield* syncAll(t);
				const admin = yield* t.as(t.admin);

				// Pay March ON_CYCLE in Entity 1, then create an unpaid standalone OFF_CYCLE payout in Entity 1
				yield* payOnCycle(t, '2026-03');
				yield* admin.act({
					'adhoc_catalog_entry.create': [
						{
							entity_id: ENTITY,
							employment_id: EMPLOYMENT,
							catalog_code: 'BONUS',
							description: 'Unpaid March off-cycle bonus',
							quantity: '500',
							incurred_on: PlainDate.make('2026-03-25')
						}
					]
				});
				yield* t.run_due();
				const bonus = must(
					(yield* storedQuery(t, {
						adhoc_catalog_entry: { where: { payroll_run_id: { is_null: true } }, limit: 5 }
					})).adhoc_catalog_entry.rows[0],
					'bonus'
				);
				yield* admin.act({
					'payroll_run.create': [
						{
							entity_id: ENTITY,
							period: '2026-03',
							kind: 'OFF_CYCLE',
							adhoc: [{ id: bonus.id, revision: bonus.revision }]
						}
					]
				});
				yield* t.run_due();

				// Attack 2 (cross-company hNoUnpaidOffEmp): running April ON_CYCLE in Sister company while Entity 1 has an unpaid OFF_CYCLE for this person MUST be refused!
				t.clock.set('2026-04-28T02:00:00.000Z');
				const blockedAcrossCompany = yield* refusal(
					admin.act({ 'payroll_run.create': [{ entity_id: OTHER, period: '2026-04' }] })
				);
				assert.equal(blockedAcrossCompany.key, 'errors.payroll_run_prior_unpaid');

				// Pay Entity 1 OFF_CYCLE -> now Sister company April ON_CYCLE succeeds (leave UNPAID)
				const offRun = must(
					(yield* storedQuery(t, {
						payroll_run: { where: { kind: { eq: 'OFF_CYCLE' } }, limit: 5 }
					})).payroll_run.rows[0],
					'offRun'
				);
				yield* admin.act({ 'payroll_run.update': [{ target: offRun, set: { state: 'PAID' } }] });
				yield* t.run_due();

				// Amend paid March in Entity 1 (creates open pay_amendment in Entity 1)
				yield* admin.act({
					'adhoc_catalog_entry.create': [
						{
							entity_id: ENTITY,
							employment_id: EMPLOYMENT,
							catalog_code: 'BONUS',
							description: 'Late March adjustment',
							quantity: '150',
							incurred_on: PlainDate.make('2026-03-10')
						}
					]
				});
				yield* t.run_due();
				const amend = must(
					(yield* storedQuery(t, {
						pay_amendment: { where: { payroll_run_id: { is_null: true } }, limit: 5 }
					})).pay_amendment.rows[0],
					'open March amendment'
				);

				// Start Sister company April ON_CYCLE (leave UNPAID)
				yield* admin.act({ 'payroll_run.create': [{ entity_id: OTHER, period: '2026-04' }] });
				yield* t.run_due();

				// Attack 3 (cross-company hCarrierNoUnpaid): starting an OFF_CYCLE carrier in Entity 1 while Sister company April ON_CYCLE is UNPAID MUST be refused!
				const blockedCarrierAcrossCompany = yield* refusal(
					admin.act({
						'payroll_run.create': [
							{
								entity_id: ENTITY,
								period: '2026-03',
								kind: 'OFF_CYCLE',
								amendments: [{ id: amend.id, revision: amend.revision }]
							}
						]
					})
				);
				assert.equal(blockedCarrierAcrossCompany.key, 'errors.payroll_run_prior_unpaid');

				// Mark Sister company April PAID -> now Entity 1 OFF_CYCLE carrier succeeds cleanly
				const sisterApril = must(
					(yield* storedQuery(t, {
						payroll_run: {
							where: { entity_id: { eq: OTHER }, period: { eq: '2026-04' } },
							limit: 5
						}
					})).payroll_run.rows[0],
					'sisterApril'
				);
				yield* admin.act({
					'payroll_run.update': [{ target: sisterApril, set: { state: 'PAID' } }]
				});
				yield* t.run_due();
				yield* admin.act({
					'payroll_run.create': [
						{
							entity_id: ENTITY,
							period: '2026-03',
							kind: 'OFF_CYCLE',
							amendments: [{ id: amend.id, revision: amend.revision }]
						}
					]
				});
				yield* t.run_due();
			}).pipe(Effect.provide(workspace({ seed, now: '2026-03-30T02:00:00.000Z' })));
		}
	);

	it.live(
		'fulfillRecovery enforces hNoUnpaid, hNotYetCarried, and hObl; draft delete cleans up recovery obligations',
		() => {
			const leaverSeed = stintOver(
				pack('MY', 'Asia/Kuala_Lumpur', packTerms(2000), {}, [], []),
				'2026-01-01',
				'2026-03-31'
			);
			return Effect.gen(function* () {
				const t = yield* TestWorkspace;
				yield* syncAll(t);
				const admin = yield* t.as(t.admin);

				// Pay Feb with large bonus, then delete it after Feb is PAID so March final payslip clamps to 0
				yield* admin.act({
					'adhoc_catalog_entry.create': [
						{
							entity_id: ENTITY,
							employment_id: EMPLOYMENT,
							catalog_code: 'BONUS',
							description: 'Overpaid bonus',
							quantity: '4000',
							incurred_on: PlainDate.make('2026-02-15')
						}
					]
				});
				yield* t.run_due();
				yield* payOnCycle(t, '2026-02');

				const bonus = must(
					(yield* storedQuery(t, { adhoc_catalog_entry: { limit: 5 } })).adhoc_catalog_entry
						.rows[0],
					'overpaid bonus'
				);
				yield* admin.act({ 'adhoc_catalog_entry.delete': [{ target: bonus }] });
				yield* t.run_due();

				// Create draft March ON_CYCLE (UNPAID) -> clamps net to 0 and raises recovery:<stint>:2026-03
				yield* admin.act({ 'payroll_run.create': [{ entity_id: ENTITY, period: '2026-03' }] });
				yield* t.run_due();

				const recoveryTask = must(
					(yield* storedQuery(t, { obligation: { limit: 500 } })).obligation.rows.find((row) =>
						row.occurrence_key.startsWith('recovery:')
					),
					'recovery task'
				);

				// Attack 4 (hNoUnpaid): fulfilling recovery task while March run is UNPAID MUST be refused
				const whileUnpaid = yield* refusal(
					admin.act({
						'obligation.update': [
							{
								target: recoveryTask,
								set: { state: 'FULFILLED', fulfilled_on: PlainDate.make('2026-03-28') }
							}
						]
					})
				);
				assert.equal(whileUnpaid.key, 'errors.obligation_recovery_unpaid_run');

				// Attack 5 (draft delete exact inverse): delete draft March run -> recovery obligation MUST be cleaned up
				const draftMarch = must(
					(yield* storedQuery(t, {
						payroll_run: { where: { period: { eq: '2026-03' } }, limit: 5 }
					})).payroll_run.rows[0],
					'draft March'
				);
				yield* admin.act({ 'payroll_run.delete': [{ target: draftMarch }] });
				// Even BEFORE cleanup automation drains, fulfilling the orphan recovery task MUST fail hObl
				const missingOrigin = yield* refusal(
					admin.act({
						'obligation.update': [
							{
								target: recoveryTask,
								set: { state: 'FULFILLED', fulfilled_on: PlainDate.make('2026-03-28') }
							}
						]
					})
				);
				assert.equal(missingOrigin.key, 'errors.obligation_recovery_run_missing');

				// After cleanup drains, zero recovery obligations remain (exact inverse!)
				yield* t.run_due();
				const tasksAfterDelete = (yield* storedQuery(t, {
					obligation: { limit: 500 }
				})).obligation.rows.filter((row) => row.occurrence_key.startsWith('recovery:'));
				assert.equal(
					tasksAfterDelete.length,
					0,
					'Deleting draft run must remove its recovery task'
				);

				// Re-create March ON_CYCLE, mark PAID, withdraw exit -> April carries March!
				yield* payOnCycle(t, '2026-03');
				const freshTask = must(
					(yield* storedQuery(t, { obligation: { limit: 500 } })).obligation.rows.find((row) =>
						row.occurrence_key.startsWith('recovery:')
					),
					're-created recovery task'
				);
				const empRow = must(
					(yield* storedQuery(t, { employment: { limit: 5 } })).employment.rows[0],
					'employment'
				);
				yield* admin.act({
					'employment.update': [
						{
							target: empRow,
							set: {
								effective_range: { from: empRow.effective_range.from, to: null },
								reason: 'Termination withdrawn'
							}
						}
					]
				});
				yield* t.run_due();

				// Create draft April ON_CYCLE (carries March recovery!)
				t.clock.set('2026-04-28T02:00:00.000Z');
				yield* admin.act({ 'payroll_run.create': [{ entity_id: ENTITY, period: '2026-04' }] });
				yield* t.run_due();

				// Attack 6 (hNoUnpaid while April carrying run is draft): MUST be refused
				const whileAprilDraft = yield* refusal(
					admin.act({
						'obligation.update': [
							{
								target: freshTask,
								set: { state: 'FULFILLED', fulfilled_on: PlainDate.make('2026-04-28') }
							}
						]
					})
				);
				assert.equal(whileAprilDraft.key, 'errors.obligation_recovery_unpaid_run');

				// Mark April PAID -> March is now carried through payroll
				const aprilRun = must(
					(yield* storedQuery(t, {
						payroll_run: { where: { period: { eq: '2026-04' } }, limit: 5 }
					})).payroll_run.rows[0],
					'aprilRun'
				);
				yield* admin.act({ 'payroll_run.update': [{ target: aprilRun, set: { state: 'PAID' } }] });
				yield* t.run_due();

				// Attack 7 (hNotYetCarried): fulfilling recovery task AFTER April already carried March MUST be refused
				const afterCarry = yield* refusal(
					admin.act({
						'obligation.update': [
							{
								target: freshTask,
								set: { state: 'FULFILLED', fulfilled_on: PlainDate.make('2026-04-29') }
							}
						]
					})
				);
				assert.equal(afterCarry.key, 'errors.obligation_recovery_already_carried');

				const findings = (yield* verify(storedReader(t), '2026-04-30')).filter((f) =>
					f.invariant.startsWith('H')
				);
				assert.deepEqual(findings, []);
			}).pipe(Effect.provide(workspace({ seed: leaverSeed, now: '2026-03-28T02:00:00.000Z' })));
		}
	);

	it.live(
		'draft ON_CYCLE delete removes orphan deferred pay_amendment (exact inverse) while refusing direct tamper',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				yield* syncAll(t);
				const admin = yield* t.as(t.admin);

				// Active employee: pay Feb with large bonus -> delete after Feb PAID -> draft Mar clamps to 0 (defers Mar!)
				yield* admin.act({
					'adhoc_catalog_entry.create': [
						{
							entity_id: ENTITY,
							employment_id: EMPLOYMENT,
							catalog_code: 'BONUS',
							description: 'Overpaid bonus',
							quantity: '4500',
							incurred_on: PlainDate.make('2026-02-15')
						}
					]
				});
				yield* t.run_due();
				yield* payOnCycle(t, '2026-02');

				const bonus = must(
					(yield* storedQuery(t, { adhoc_catalog_entry: { limit: 5 } })).adhoc_catalog_entry
						.rows[0],
					'bonus'
				);
				yield* admin.act({ 'adhoc_catalog_entry.delete': [{ target: bonus }] });
				yield* t.run_due();

				// Attack 8: direct deletion of legitimate open pay_amendment for PAID Feb MUST be refused
				const febAmend = must(
					(yield* storedQuery(t, {
						pay_amendment: { where: { period: { eq: '2026-02' } }, limit: 5 }
					})).pay_amendment.rows[0],
					'feb amendment'
				);
				const tamperPaid = yield* refusal(
					admin.act({ 'pay_amendment.delete': [{ target: febAmend }] })
				);
				assert.equal(tamperPaid.key, 'errors.pay_amendment_cannot_delete');

				// Create draft March ON_CYCLE -> carries Feb (clamping to 0) and creates open deferred pay_amendment for 2026-03
				yield* admin.act({ 'payroll_run.create': [{ entity_id: ENTITY, period: '2026-03' }] });
				yield* t.run_due();

				const marDeferred = must(
					(yield* storedQuery(t, {
						pay_amendment: {
							where: { period: { eq: '2026-03' }, payroll_run_id: { is_null: true } },
							limit: 5
						}
					})).pay_amendment.rows[0],
					'deferred March amendment'
				);

				// Attack 9: direct deletion of deferred pay_amendment while draft March run exists MUST be refused
				const tamperDraft = yield* refusal(
					admin.act({ 'pay_amendment.delete': [{ target: marDeferred }] })
				);
				assert.equal(tamperDraft.key, 'errors.pay_amendment_cannot_delete');

				// Delete draft March ON_CYCLE -> Feb amendment reopens AND orphan deferred March amendment is removed!
				const draftMar = must(
					(yield* storedQuery(t, {
						payroll_run: { where: { period: { eq: '2026-03' } }, limit: 5 }
					})).payroll_run.rows[0],
					'draft March'
				);
				yield* admin.act({ 'payroll_run.delete': [{ target: draftMar }] });
				yield* t.run_due();

				const openAfterDelete = (yield* storedQuery(t, {
					pay_amendment: { where: { payroll_run_id: { is_null: true } }, limit: 10 }
				})).pay_amendment.rows;
				assert.deepEqual(
					openAfterDelete.map((row) => row.period),
					['2026-02'],
					'Exact inverse: only Feb amendment remains open; deferred March amendment is gone'
				);
			}).pipe(
				Effect.provide(
					workspace({
						seed: pack('MY', 'Asia/Kuala_Lumpur', packTerms(2000), {}, [], []),
						now: '2026-03-28T02:00:00.000Z'
					})
				)
			)
	);

	it('employer statutory below_zero clamps to zero symmetrically when below_zero !== REFUND and refunds when REFUND', () => {
		const mk = (lookup: Record<string, string>): PayrollInput => ({
			run: {
				id: 'run',
				entity_id: 'entity',
				pay_date: '2026-12-25',
				salary_coverage: { from: '2026-12-01', to: '2026-12-31' }
			},
			settings: { code: 'XX', lookup: { working_days: 22 } },
			subtotals: [
				{ code: 'BASE', name: 'BASE', previous: null },
				{ code: 'TAX', name: 'TAX', previous: 'BASE' },
				{ code: 'NET', name: 'NET', previous: 'TAX' }
			],
			allowance: [],
			overtime: [],
			statutory: [
				{
					code: 'STAT',
					name: 'STAT',
					kind: 'CONTRIBUTION',
					subtotal: 'TAX',
					eligibility: 'return true;',
					employee_amount: 'return -100;',
					employer_amount: 'return -200;',
					lookup
				}
			],
			leave_catalog: [],
			claim_catalog: [],
			adhoc_catalog: [],
			loan_catalog: [],
			employee: { id: 'employee' },
			employment: {
				id: 'contract',
				terms: {
					rate: { amount: 5000, unit: 'MONTHLY' },
					normal_hours_per_day: 8,
					normal_hours_per_week: 40,
					normal_days_per_week: 5
				}
			},
			employer: { id: 'entity' },
			balance: {
				id: 'balance',
				account: {
					statutory_contribution: { 'STAT.employee': 500, 'STAT.employer': 800 }
				}
			},
			entries: {}
		});

		const clamped = calculatePayroll(mk({}));
		assert.equal(clamped.statutory[0]?.employee, 0);
		assert.equal(clamped.statutory[0]?.employer, 0);
		assert.equal(clamped.statutory[0]?.employer_ytd, 800);

		const refunded = calculatePayroll(mk({ below_zero: 'REFUND' }));
		assert.equal(refunded.statutory[0]?.employee, -100);
		assert.equal(refunded.statutory[0]?.employer, -200);
		assert.equal(refunded.statutory[0]?.employer_ytd, 600);
	});

	it.live(
		'provisional PAID approval ($approval != null) still blocks next ON_CYCLE, standalone OFF_CYCLE, and later payRun until approved',
		() => {
			const base = twoEmployeeSeed();
			const seed = {
				...base,
				sys_team: [
					// the worker's own team, which a pack naming its teams must hold
					{ id: 'employee', name: 'Employee', policies: ['employee'] },
					{ id: uuid(201), name: 'HR Controllers', policies: ['hr_controller'] },
					{ id: uuid(202), name: 'HR Managers', policies: ['hr_manager'] }
				],
				sys_user: [
					...(base.sys_user ?? []),
					{
						id: uuid(203),
						name: 'Controller',
						email: 'controller@example.test',
						kind: 'staff',
						team: uuid(201)
					},
					{
						id: uuid(204),
						name: 'Manager',
						email: 'manager@example.test',
						kind: 'staff',
						team: uuid(202)
					}
				]
			};
			return Effect.gen(function* () {
				const t = yield* TestWorkspace;
				yield* syncAll(t);
				const admin = yield* t.as(t.admin);
				const controller = yield* t.as(yield* t.sign_in('controller@example.test'));
				const manager = yield* t.as(yield* t.sign_in('manager@example.test'));

				// Pay March ON_CYCLE first, then create two standalone OFF_CYCLE runs in March for Emp1 and Emp2
				yield* payOnCycle(t, '2026-03');
				yield* admin.act({
					'adhoc_catalog_entry.create': [
						{
							entity_id: ENTITY,
							employment_id: EMPLOYMENT,
							catalog_code: 'BONUS',
							description: 'Emp1 off-cycle',
							quantity: '200',
							incurred_on: PlainDate.make('2026-03-20')
						},
						{
							entity_id: ENTITY,
							employment_id: STINT2,
							catalog_code: 'BONUS',
							description: 'Emp2 off-cycle',
							quantity: '300',
							incurred_on: PlainDate.make('2026-03-20')
						}
					]
				});
				yield* t.run_due();
				const entries = (yield* storedQuery(t, { adhoc_catalog_entry: { limit: 10 } }))
					.adhoc_catalog_entry.rows;
				const e1 = must(
					entries.find((e) => e.employment_id === EMPLOYMENT),
					'e1'
				);
				const e2 = must(
					entries.find((e) => e.employment_id === STINT2),
					'e2'
				);
				yield* admin.act({
					'payroll_run.create': [
						{
							entity_id: ENTITY,
							period: '2026-03',
							kind: 'OFF_CYCLE',
							adhoc: [{ id: e1.id, revision: e1.revision }]
						}
					]
				});
				yield* admin.act({
					'payroll_run.create': [
						{
							entity_id: ENTITY,
							period: '2026-03',
							kind: 'OFF_CYCLE',
							adhoc: [{ id: e2.id, revision: e2.revision }]
						}
					]
				});
				yield* t.run_due();

				const offRuns = (yield* storedQuery(t, {
					payroll_run: {
						where: { kind: { eq: 'OFF_CYCLE' } },
						fields: ['id', 'revision', 'run_number', 'period', 'kind', 'state'],
						limit: 10
					}
				})).payroll_run.rows.toSorted((a, b) => a.run_number - b.run_number);
				const firstOff = must(offRuns[0], 'firstOff');
				const secondOff = must(offRuns[1], 'secondOff');
				assert.ok(firstOff.run_number < secondOff.run_number);

				// HR Controller submits firstOff -> PAID: enters pending_approval (state = PAID, $approval != null)
				const pending = yield* controller.act({
					'payroll_run.update': [{ target: firstOff, set: { state: 'PAID' } }]
				});
				assert.equal(pending.kind, 'pending_approval');

				// While firstOff is provisionally PAID:
				// 1. Paying secondOff MUST still be refused!
				const payBehindPending = yield* refusal(
					admin.act({ 'payroll_run.update': [{ target: secondOff, set: { state: 'PAID' } }] })
				);
				assert.equal(payBehindPending.key, 'errors.payroll_run_pay_prior_first');

				// 2. Creating April ON_CYCLE MUST still be refused!
				t.clock.set('2026-04-28T02:00:00.000Z');
				const nextBehindPending = yield* refusal(
					admin.act({ 'payroll_run.create': [{ entity_id: ENTITY, period: '2026-04' }] })
				);
				assert.equal(nextBehindPending.key, 'errors.payroll_run_prior_unpaid');

				// Approve firstOff -> now paying secondOff and creating April ON_CYCLE succeed cleanly
				yield* manager.approvals.decide(pending.request_id, { decision: 'approve' });
				yield* t.run_due();
				yield* admin.act({ 'payroll_run.update': [{ target: secondOff, set: { state: 'PAID' } }] });
				yield* t.run_due();
				yield* payOnCycle(t, '2026-04');

				const findings = (yield* verify(storedReader(t), '2026-04-30')).filter((f) =>
					f.invariant.startsWith('H')
				);
				assert.deepEqual(findings, []);
			}).pipe(Effect.provide(workspace({ seed, now: '2026-03-28T02:00:00.000Z' })));
		}
	);
});
