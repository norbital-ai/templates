// Entity-scoped HR controller assignment & strict multi-entity isolation tests:
// - Multiple HR controllers assigned to one entity, and one controller assigned to multiple entities
// - Assigned controller sees ONLY assigned entities' employees, salaries (contract_terms), payslips,
//   runs, balances, ledger, leaves, and pay groups — zero rows from unassigned entities
// - Cross-entity employee transfers never leak unassigned stints or salaries via nested relations
// - Strict write verdicts block mutations on unassigned entities and block self-assignment escalation
import assert from 'node:assert/strict';
import { describe, it } from '@effect/vitest';
import { PlainDate } from '@norbital-ai/fuselage';
import { TestWorkspace } from '@norbital-ai/fuselage-cli/test';
import { Effect } from 'effect';
import { idOf } from '../../src/lib/reads.ts';
import { books } from '../books.ts';
import {
	ENTITY,
	leaveCreate,
	pack,
	packTerms,
	lawWith,
	query,
	storedQuery,
	syncAll,
	uuid,
	wholeDays,
	workspace,
	Company
} from '../kit.ts';
import { closed, settled } from '../pay_kit.ts';

const ENTITY_B = idOf('entity', uuid(201));
const PAY_GROUP_B = idOf('pay_group', uuid(202));
const PERSON_A = idOf('employee_profile', uuid(4));
const EMP_A = idOf('employment', uuid(6));
const PERSON_B = idOf('employee_profile', uuid(205));
const EMP_B = idOf('employment', uuid(206));
const EMP_A_TRANSFER_TO_B = idOf('employment', uuid(207));

const ALICE_ID = idOf('sys_user', uuid(301));
const BOB_ID = idOf('sys_user', uuid(302));
const CHARLIE_ID = idOf('sys_user', uuid(303));
const MANAGER_ID = idOf('sys_user', uuid(304));
const GLOBAL_HR_ID = idOf('sys_user', uuid(305));
const L1_MGR_ID = idOf('sys_user', uuid(306));
const EXEC_USER_ID = idOf('sys_user', uuid(307));
const SUP_ID = idOf('sys_user', uuid(308));
const SENIOR_ID = idOf('sys_user', uuid(309));
const EXEC_MANAGER_ID = idOf('sys_user', uuid(310));

const ENTITY_CONF = idOf('entity', uuid(220));
const PAY_GROUP_CONF = idOf('pay_group', uuid(221));
const EXEC_PERSON = idOf('employee_profile', uuid(222));
const EXEC_EMP = idOf('employment', uuid(223));

const twoEntitySeed = () => {
	const base = pack('MY', 'Asia/Kuala_Lumpur', packTerms(4000, 'MANUAL_LABOUR'), {}, [], []);
	return {
		...base,
		sys_user: [
			...(base.sys_user ?? []),
			{
				id: ALICE_ID,
				name: 'Alice Entity-A HR',
				email: 'alice.hr@example.com',
				team: 'entity_hr_controller',
				admin: false
			},
			{
				id: BOB_ID,
				name: 'Bob Dual-Entity HR',
				email: 'bob.hr@example.com',
				team: 'entity_hr_controller',
				admin: false
			},
			{
				id: CHARLIE_ID,
				name: 'Charlie Unassigned HR',
				email: 'charlie.hr@example.com',
				team: 'entity_hr_controller',
				admin: false
			},
			{
				id: MANAGER_ID,
				name: 'HR Manager',
				email: 'manager.hr@example.com',
				team: 'hr_manager',
				admin: false
			}
		],
		entity: [
			...(base.entity ?? []),
			{
				id: ENTITY_B,
				code: 'ENTB',
				name: 'Entity Bravo Sdn Bhd',
				settings_code: 'MY',
				time_zone: 'Asia/Kuala_Lumpur'
			}
		],
		entity_change: [
			...(base.entity_change ?? []),
			{
				id: idOf('entity_change', uuid(210)),
				entity_id: ENTITY_B,
				effective_from: '2025-12-01'
			}
		],
		pay_group: [
			...(base.pay_group ?? []),
			{
				...(base.pay_group?.[0] ?? {}),
				id: PAY_GROUP_B,
				entity_id: ENTITY_B,
				name: 'Bravo Monthly'
			}
		],
		employee_profile: [
			...(base.employee_profile ?? []),
			{
				id: PERSON_B,
				name: 'Bravo Staff',
				true_as_of: '2026-01-01',
				date_of_birth: '1992-05-10',
				gender: 'FEMALE'
			}
		],
		employment: [
			...(base.employment ?? []),
			{
				id: EMP_B,
				employee_id: PERSON_B,
				entity_id: ENTITY_B,
				employee_number: 'ENTB-0001',
				effective_range: { from: '2026-01-01', to: null }
			}
		],
		contract_terms: [
			...(base.contract_terms ?? []),
			{
				...(base.contract_terms?.[0] ?? {}),
				id: idOf('contract_terms', uuid(211)),
				employment_id: EMP_B,
				effective_from: '2026-01-01',
				pay_group_id: PAY_GROUP_B,
				rate: { amount: 9500, unit: 'MONTHLY' }
			}
		],
		statutory_parameters: [
			...(base.statutory_parameters ?? []),
			{
				id: idOf('statutory_parameters', uuid(212)),
				employment_id: EMP_B,
				effective_from: '2026-01-01',
				parameters: { residency_status: 'CITIZEN' }
			}
		]
	};
};

describe('entity_hr_controller multi-assignment & strict entity isolation', () => {
	it.live(
		'supports multiple HR controllers per entity and isolates reads, writes, payslips, salaries, and balances strictly to assigned entities',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				yield* syncAll(t);
				const hrManager = yield* t.as(t.member(['hr_manager'], { id: MANAGER_ID }));

				// Assign MULTIPLE controllers (Alice & Bob) to Entity A, and Bob ALSO to Entity B; leave Charlie unassigned
				yield* hrManager.act({
					'entity_hr_controller.create': [
						{ entity_id: ENTITY, user_id: ALICE_ID },
						{ entity_id: ENTITY, user_id: BOB_ID },
						{ entity_id: ENTITY_B, user_id: BOB_ID }
					]
				});

				// Run March payroll on both Entity A and Entity B so both entities have runs & payslips
				yield* hrManager.act({
					'payroll_run.create': [
						{ entity_id: ENTITY, period: '2026-03' },
						{ entity_id: ENTITY_B, period: '2026-03' }
					]
				});
				yield* settled(t);
				const allRuns = (yield* storedQuery(t, { payroll_run: { limit: 10 } })).payroll_run.rows;
				yield* hrManager.act({
					'payroll_run.update': allRuns.map((target) => ({
						target,
						set: { state: 'CLOSED' as const }
					}))
				});
				yield* settled(t);

				const alice = yield* t.as(t.member(['entity_hr_controller'], { id: ALICE_ID }));
				const bob = yield* t.as(t.member(['entity_hr_controller'], { id: BOB_ID }));
				const charlie = yield* t.as(t.member(['entity_hr_controller'], { id: CHARLIE_ID }));

				// 1. Alice (assigned to Entity A only) sees ONLY Entity A across every HR/payroll model
				const aliceData = yield* query(t, alice, {
					entity: { fields: ['id', 'name'], limit: 10 },
					employee_profile: { fields: ['id', 'name'], limit: 10 },
					employment: { fields: ['id', 'entity_id'], limit: 10 },
					contract_terms: { fields: ['id', 'employment_id', 'rate'], limit: 10 },
					payroll_run: { fields: ['id', 'entity_id', 'period'], limit: 10 },
					payslip: {
						fields: ['id', 'net_pay'],
						payroll_run_id: { fields: ['entity_id'] },
						limit: 10
					},
					employee_balance: { fields: ['id', 'employee_id'], limit: 10 },
					pay_group: { fields: ['id', 'entity_id'], limit: 10 }
				});
				assert.deepEqual(
					aliceData.entity.rows.map((r) => r.id),
					[ENTITY]
				);
				assert.deepEqual(
					aliceData.employee_profile.rows.map((r) => r.id),
					[PERSON_A]
				);
				assert.deepEqual(
					aliceData.employment.rows.map((r) => r.entity_id),
					[ENTITY]
				);
				assert.ok(aliceData.contract_terms.rows.every((r) => r.employment_id === EMP_A));
				assert.deepEqual(
					aliceData.payroll_run.rows.map((r) => r.entity_id),
					[ENTITY]
				);
				assert.deepEqual(
					aliceData.payslip.rows.map((r) => r.payroll_run_id?.entity_id),
					[ENTITY]
				);
				assert.deepEqual(
					aliceData.employee_balance.rows.map((r) => r.employee_id),
					[PERSON_A]
				);
				assert.ok(aliceData.pay_group.rows.every((r) => r.entity_id === ENTITY));

				// 2. Bob (assigned to BOTH Entity A & Entity B) sees BOTH entities' profiles, salaries, and payslips
				const bobData = yield* query(t, bob, {
					entity: { fields: ['id'], limit: 10 },
					employee_profile: { fields: ['id'], limit: 10 },
					payslip: { fields: ['id'], payroll_run_id: { fields: ['entity_id'] }, limit: 10 }
				});
				assert.equal(bobData.entity.rows.length, 2);
				assert.equal(bobData.employee_profile.rows.length, 2);
				assert.equal(bobData.payslip.rows.length, 2);

				// 3. Charlie (unassigned) sees ZERO entities, ZERO profiles, ZERO salaries, ZERO payslips
				const charlieData = yield* query(t, charlie, {
					entity: { fields: ['id'], limit: 10 },
					employee_profile: { fields: ['id'], limit: 10 },
					contract_terms: { fields: ['id'], limit: 10 },
					payslip: { fields: ['id'], limit: 10 }
				});
				assert.equal(charlieData.entity.rows.length, 0);
				assert.equal(charlieData.employee_profile.rows.length, 0);
				assert.equal(charlieData.contract_terms.rows.length, 0);
				assert.equal(charlieData.payslip.rows.length, 0);

				// 4. Write isolation: Alice CANNOT mutate Entity B or self-assign to Entity B
				const errRunB = yield* Effect.flip(
					alice.act({ 'payroll_run.create': [{ entity_id: ENTITY_B, period: '2026-04' }] })
				);
				assert.equal(errRunB._tag, 'ActRefused');

				const errSalaryB = yield* Effect.flip(
					alice.act({
						'contract_terms.create': [
							{
								employment_id: EMP_B,
								effective_from: PlainDate.make('2026-04-01'),
								rate: { amount: 12000, unit: 'MONTHLY' }
							}
						]
					})
				);
				assert.equal(errSalaryB._tag, 'ActRefused');

				const errLeaveB = yield* Effect.flip(
					alice.act({
						'leave_catalog_entry.create': [
							leaveCreate({
								employment_id: EMP_B,
								catalog_code: 'NPL',
								days: wholeDays('2026-04-06')
							})
						]
					})
				);
				assert.equal(errLeaveB._tag, 'ActRefused');

				const errEscalate = yield* Effect.flip(
					alice.act({
						'entity_hr_controller.create': [{ entity_id: ENTITY_B, user_id: ALICE_ID }]
					})
				);
				assert.equal(errEscalate._tag, 'ActRefused');

				// 5. Alice CAN operate on Entity A: create April run directly, and closing it routes to approval
				yield* alice.act({ 'payroll_run.create': [{ entity_id: ENTITY, period: '2026-04' }] });
				yield* settled(t);
				const aprRun = (yield* query(t, alice, {
					payroll_run: { where: { period: { eq: '2026-04' } }, limit: 5 }
				})).payroll_run.rows[0];
				assert.ok(aprRun !== undefined);
				const payOutcome = yield* alice.act({
					'payroll_run.update': [{ target: aprRun, set: { state: 'CLOSED' } }]
				});
				assert.equal(payOutcome.kind, 'pending_approval');
			}).pipe(Effect.provide(workspace({ seed: twoEntitySeed(), now: '2026-04-20T02:00:00.000Z' })))
	);

	it.live(
		'never leaks unassigned entity stints or salaries when an employee transfers across entities',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				yield* syncAll(t);
				const hrManager = yield* t.as(t.member(['hr_manager'], { id: MANAGER_ID }));

				// End PERSON_A's Entity A stint on 2026-03-31 and transfer PERSON_A to Entity B from 2026-04-01 at RM11,000
				const stintA = (yield* storedQuery(t, {
					employment: { where: { id: { eq: EMP_A } }, limit: 1 }
				})).employment.rows[0];
				assert.ok(stintA !== undefined);
				yield* hrManager.act({
					// the next stint first: the old one names it as the stint that continues it
					'employment.create': [
						{
							id: EMP_A_TRANSFER_TO_B,
							employee_id: PERSON_A,
							entity_id: ENTITY_B,
							employee_number: 'ENTB-0002',
							effective_range: { from: PlainDate.make('2026-04-01'), to: null }
						}
					],
					'employment.update': [
						{
							target: stintA,
							set: {
								effective_range: {
									from: PlainDate.make('2025-12-01'),
									to: PlainDate.make('2026-03-31')
								},
								ending: { kind: 'transfer', to: EMP_A_TRANSFER_TO_B }
							}
						}
					],
					'contract_terms.create': [
						{
							employment_id: EMP_A_TRANSFER_TO_B,
							effective_from: PlainDate.make('2026-04-01'),
							pay_group_id: PAY_GROUP_B,
							engagement: 'EMPLOYEE',
							rate: { amount: 11000, unit: 'MONTHLY' },
							normal_hours_per_day: 8,
							normal_hours_per_week: 40,
							normal_days_per_week: 5
						}
					],
					'entity_hr_controller.create': [{ entity_id: ENTITY, user_id: ALICE_ID }]
				});
				yield* t.run_due();

				// Alice queries PERSON_A with nested employment + terms: MUST see ONLY Entity A stint & RM4,000 salary!
				const alice = yield* t.as(t.member(['entity_hr_controller'], { id: ALICE_ID }));
				const fromEmployment = {
					where: { employment_id: { eq: EMP_A } },
					fields: ['id'],
					limit: 10,
					employment_id: {
						fields: ['id'],
						employee_id: { fields: ['name'], employment: { fields: ['entity_id'] } }
					}
				} as const;
				const indirect = yield* query(t, alice, {
					contract_terms: fromEmployment,
					statutory_parameters: fromEmployment
				});
				for (const page of [indirect.contract_terms, indirect.statutory_parameters]) {
					assert.equal(page.rows.length, 1);
					assert.deepEqual(
						page.rows.flatMap(
							(r) => r.employment_id?.employee_id?.employment.map((job) => job.entity_id) ?? []
						),
						[ENTITY]
					);
				}
				const res = yield* query(t, alice, {
					employee_profile: {
						where: { id: { eq: PERSON_A } },
						fields: ['id', 'name'],
						limit: 1,
						employment: {
							fields: ['id', 'entity_id', 'employee_number'],
							terms: { fields: ['rate'] }
						}
					}
				});
				assert.equal(res.employee_profile.rows.length, 1);
				const stints = res.employee_profile.rows[0]?.employment ?? [];
				assert.deepEqual(
					stints.map((s) => s.entity_id),
					[ENTITY]
				);
				assert.equal(
					stints
						.flatMap((s) => s.terms)
						.every((tr) => {
							const rate = tr.rate;
							return (
								typeof rate === 'object' &&
								rate !== null &&
								'amount' in rate &&
								rate.amount === 4000
							);
						}),
					true
				);
			}).pipe(Effect.provide(workspace({ seed: twoEntitySeed(), now: '2026-04-20T02:00:00.000Z' })))
	);

	it.live(
		'protects the shared profile after a confidential transfer on direct and nested reads',
		() => {
			const data = twoEntitySeed();
			const transferred = {
				...data,
				entity: data.entity.map((row) =>
					row.id === ENTITY_B ? { ...row, confidential: true } : row
				),
				entity_hr_controller: [
					{ id: uuid(414), user_id: ALICE_ID, entity_id: ENTITY },
					{ id: uuid(415), user_id: BOB_ID, entity_id: ENTITY_B }
				],
				employee_profile: data.employee_profile.map((row) =>
					row.id === PERSON_A
						? { ...row, email: 'former@example.test', identity_number: 'SECRET-IDENTITY' }
						: row
				),
				employment: [
					...data.employment.map((row) =>
						row.id === EMP_A
							? {
									...row,
									effective_range: { from: '2025-01-01', to: '2026-03-31' },
									ending: { kind: 'transfer', to: EMP_A_TRANSFER_TO_B }
								}
							: row
					),
					{
						id: EMP_A_TRANSFER_TO_B,
						employee_id: PERSON_A,
						entity_id: ENTITY_B,
						employee_number: 'PRIVATE-STINT',
						effective_range: { from: '2026-04-01', to: null }
					}
				],
				contract_terms: [
					...data.contract_terms,
					{
						...data.contract_terms[0],
						id: uuid(418),
						employment_id: EMP_A_TRANSFER_TO_B,
						effective_from: '2026-04-01',
						pay_group_id: PAY_GROUP_B
					}
				]
			};
			return Effect.gen(function* () {
				const t = yield* TestWorkspace;
				const alice = yield* t.as(t.member(['entity_hr_controller'], { id: ALICE_ID }));
				const payroll = yield* t.as(t.member(['hr_controller'], { id: GLOBAL_HR_ID }));
				const manager = yield* t.as(t.member(['hr_manager'], { id: MANAGER_ID }));
				const assigned = yield* t.as(t.member(['entity_hr_controller'], { id: BOB_ID }));
				const self = yield* t.as(t.member(['employee'], { id: uuid(3) }));
				yield* syncAll(t);
				yield* manager.act({ 'payroll_run.create': [{ entity_id: ENTITY, period: '2026-03' }] });
				yield* settled(t);
				const [target] = (yield* storedQuery(t, {
					employee_profile: { where: { id: { eq: PERSON_A } }, limit: 1 }
				})).employee_profile.rows;
				assert.ok(target);
				yield* manager.act({
					'employee_profile.update': [{ target, set: { email: 'protected@example.test' } }]
				});
				for (const allowed of [self, assigned, manager]) {
					const current = yield* allowed.query({
						employee_profile: { where: { id: { eq: PERSON_A } }, fields: ['email'], limit: 1 }
					});
					assert.ok(JSON.stringify(current).includes('protected@example.test'));
				}
				assert.ok((yield* manager.history('employee_profile', PERSON_A)).length > 0);
				const fromStint = {
					where: { employment_id: { eq: EMP_A } },
					fields: ['id'],
					limit: 10,
					employment_id: {
						fields: ['id'],
						employee_id: {
							fields: ['email'],
							employment: { fields: ['employee_number'] }
						}
					}
				} as const;
				const read = (caller: typeof alice) =>
					caller.query({
						employee_profile: {
							where: { id: { eq: PERSON_A } },
							fields: ['email'],
							limit: 1
						},
						entity: {
							where: { id: { eq: ENTITY } },
							fields: ['id'],
							limit: 1,
							employment: { fields: ['id'], employee_id: { fields: ['email'] } }
						},
						employment: {
							where: { id: { eq: EMP_A } },
							fields: ['id'],
							limit: 1,
							employee_id: { fields: ['email'], dependants: { fields: ['name'] } }
						},
						payslip: {
							where: { payroll_run_id: { is: { entity_id: { eq: ENTITY } } } },
							fields: ['id'],
							limit: 5,
							employment_id: { fields: ['id'], employee_id: { fields: ['identity_number'] } },
							employee_id: { fields: ['user_id'] }
						},
						contract_terms: fromStint,
						statutory_parameters: fromStint
					});
				const full = JSON.stringify(yield* read(manager));
				assert.ok(
					full.includes('SECRET-IDENTITY') &&
						full.includes('PRIVATE-STINT') &&
						full.includes('protected@example.test')
				);
				for (const restricted of [alice, payroll]) {
					assert.deepEqual(yield* restricted.history('employee_profile', PERSON_A), []);
					const got = yield* read(restricted);
					for (const key of [
						'payslip',
						'contract_terms',
						'statutory_parameters',
						'employment',
						'entity',
						'employee_profile'
					] as const) {
						const page = got[key];
						assert.ok(page && 'rows' in page);
						assert.equal(page.rows.length, key === 'employee_profile' ? 0 : 1, key);
					}
					const leaked = Object.entries(got).filter(([, v]) =>
						/SECRET-IDENTITY|PRIVATE-STINT|protected@example|former@example/.test(JSON.stringify(v))
					);
					assert.deepEqual(
						leaked.map(([key]) => key),
						[]
					);
				}
			}).pipe(Effect.provide(workspace({ seed: transferred, now: '2026-04-20T02:00:00.000Z' })));
		}
	);

	it.live(
		'confidential records require explicit HR assignment, HR manager or read-only L1 access',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				yield* syncAll(t);
				const hrManager = yield* t.as(t.member(['hr_manager'], { id: MANAGER_ID }));
				const seniorMgmt = yield* t.as(t.member(['senior_management'], { id: SENIOR_ID }));
				const globalHr = yield* t.as(t.member(['hr_controller'], { id: GLOBAL_HR_ID }));
				const entityHr = yield* t.as(t.member(['entity_hr_controller'], { id: ALICE_ID }));
				const l1Mgr = yield* t.as(t.member(['manager'], { id: L1_MGR_ID }));
				const sup = yield* t.as(t.member(['supervisor'], { id: SUP_ID }));
				const kiosk = yield* t.as(t.member(['kiosk']));
				const execEmployee = yield* t.as(
					t.member(['employee'], { id: EXEC_USER_ID, teams: ['employee'] })
				);
				// the Employee team's parent: the exec's direct manager
				const execManager = yield* t.as(
					t.member(['employee', 'supervisor'], {
						id: EXEC_MANAGER_ID,
						teams: ['production_manager']
					})
				);

				// Assign Alice to normal Entity A
				yield* hrManager.act({
					'entity_hr_controller.create': [{ entity_id: ENTITY, user_id: ALICE_ID }]
				});
				assert.ok(yield* Effect.flip(seniorMgmt.query({ payroll_run: { limit: 1 } })));
				const confidentialTask = {
					entity_id: ENTITY_CONF,
					employee_id: EXEC_PERSON,
					employment_id: EXEC_EMP,
					title: 'Private task',
					occurrence_key: 'private:confidential'
				};
				assert.ok(
					yield* Effect.flip(
						hrManager.act({ 'obligation.create': [{ ...confidentialTask, entity_id: ENTITY }] })
					)
				);
				yield* hrManager.act({ 'obligation.create': [confidentialTask] });
				for (const caller of [globalHr, entityHr]) {
					const result = yield* query(t, caller, {
						obligation: { limit: 20, employee_id: { fields: ['name'] } }
					});
					assert.ok(!JSON.stringify(result).includes('Private task'));
				}
				for (const caller of [sup, kiosk, execEmployee, execManager, seniorMgmt])
					assert.ok(yield* Effect.flip(caller.query({ obligation: { limit: 1 } })));
				const [task] = (yield* query(t, l1Mgr, {
					obligation: { where: { occurrence_key: { eq: 'private:confidential' } }, limit: 1 }
				})).obligation.rows;
				assert.ok(task);
				assert.ok(
					yield* Effect.flip(
						l1Mgr.act({ 'obligation.update': [{ target: task, set: { state: 'FULFILLED' } }] })
					)
				);
				assert.ok(
					yield* Effect.flip(
						l1Mgr.act({ 'obligation.create': [{ ...confidentialTask, occurrence_key: 'another' }] })
					)
				);
				// Global HR controller CANNOT assign controllers or toggle confidential flag
				const hrAssignErr = yield* Effect.flip(
					globalHr.act({
						'entity_hr_controller.create': [{ entity_id: ENTITY, user_id: BOB_ID }]
					})
				);
				assert.equal(hrAssignErr._tag, 'ActRefused');
				const entABefore = (yield* storedQuery(t, {
					entity: { where: { id: { eq: ENTITY } }, limit: 1 }
				})).entity.rows[0];
				assert.ok(entABefore !== undefined);
				const hrToggleErr = yield* Effect.flip(
					globalHr.act({
						'entity.update': [{ target: entABefore, set: { confidential: true } }]
					})
				);
				assert.equal(hrToggleErr._tag, 'ActRefused');

				// Run March payroll on both normal Entity A and confidential ENTITY_CONF
				yield* hrManager.act({
					'payroll_run.create': [
						{ entity_id: ENTITY, period: '2026-03' },
						{ entity_id: ENTITY_CONF, period: '2026-03' }
					]
				});
				yield* settled(t);

				// 1. HR Manager & L1 see BOTH entities & confidential executive salary/payslip
				for (const privileged of [hrManager, l1Mgr]) {
					const got = yield* query(t, privileged, {
						entity: { fields: ['id', 'confidential'], limit: 10 },
						employee_profile: { fields: ['id'], limit: 10 },
						contract_terms: { fields: ['id', 'employment_id'], limit: 10 },
						payslip: { fields: ['id'], payroll_run_id: { fields: ['entity_id'] }, limit: 10 },
						payroll_run: { fields: ['id', 'entity_id'], limit: 10 }
					});
					assert.ok(got.entity.rows.some((r) => r.id === ENTITY_CONF && r.confidential));
					assert.ok(got.employee_profile.rows.some((r) => r.id === EXEC_PERSON));
					assert.ok(got.contract_terms.rows.some((r) => r.employment_id === EXEC_EMP));
					assert.ok(got.payslip.rows.some((r) => r.payroll_run_id?.entity_id === ENTITY_CONF));
					assert.ok(got.payroll_run.rows.some((r) => r.entity_id === ENTITY_CONF));
				}

				// 2. Global HR controller, unassigned entity HR controller see ZERO confidential rows across ALL tables
				for (const restricted of [globalHr, entityHr]) {
					const got = yield* query(t, restricted, {
						entity: { fields: ['id'], limit: 10 },
						employee_profile: { fields: ['id'], limit: 10 },
						employment: { fields: ['id', 'entity_id'], limit: 10 },
						contract_terms: { fields: ['id', 'employment_id'], limit: 10 },
						statutory_parameters: { fields: ['id', 'employment_id'], limit: 10 },
						payslip: { fields: ['id'], payroll_run_id: { fields: ['entity_id'] }, limit: 10 },
						payroll_run: { fields: ['id', 'entity_id'], limit: 10 },
						employee_balance: { fields: ['id', 'employee_id'], limit: 10 },
						pay_group: { fields: ['id', 'entity_id'], limit: 10 }
					});
					assert.ok(got.entity.rows.every((r) => r.id !== ENTITY_CONF));
					assert.ok(got.employee_profile.rows.every((r) => r.id !== EXEC_PERSON));
					assert.ok(got.employment.rows.every((r) => r.entity_id !== ENTITY_CONF));
					assert.ok(got.contract_terms.rows.every((r) => r.employment_id !== EXEC_EMP));
					assert.ok(got.statutory_parameters.rows.every((r) => r.employment_id !== EXEC_EMP));
					assert.ok(got.payslip.rows.every((r) => r.payroll_run_id?.entity_id !== ENTITY_CONF));
					assert.ok(got.payroll_run.rows.every((r) => r.entity_id !== ENTITY_CONF));
					assert.ok(got.employee_balance.rows.every((r) => r.employee_id !== EXEC_PERSON));
					assert.ok(got.pay_group.rows.every((r) => r.entity_id !== ENTITY_CONF));
				}

				// 3. Kiosk sees ZERO confidential entity, employment, or executive profile rows
				const kioskGot = yield* query(t, kiosk, {
					entity: { output: 'kiosk', fields: ['id'], limit: 10 },
					employee_profile: {
						output: 'kiosk',
						fields: ['id'],
						employment: { fields: ['entity_id'] },
						limit: 10
					}
				});
				assert.ok(kioskGot.entity.rows.every((r) => r.id !== ENTITY_CONF));
				assert.ok(
					kioskGot.employee_profile.rows.every(
						(r) => r.id !== EXEC_PERSON && r.employment.every((e) => e.entity_id !== ENTITY_CONF)
					)
				);

				// 4. Global HR controller CANNOT write to confidential entity or executive
				const errConfRun = yield* Effect.flip(
					globalHr.act({ 'payroll_run.create': [{ entity_id: ENTITY_CONF, period: '2026-04' }] })
				);
				assert.equal(errConfRun._tag, 'ActRefused');
				const errConfSalary = yield* Effect.flip(
					globalHr.act({
						'contract_terms.create': [
							{
								employment_id: EXEC_EMP,
								effective_from: PlainDate.make('2026-04-01'),
								rate: { amount: 1, unit: 'MONTHLY' }
							}
						]
					})
				);
				assert.equal(errConfSalary._tag, 'ActRefused');

				// Ordinary assignments cannot silently become confidential assignments.
				const entA = (yield* storedQuery(t, {
					entity: { where: { id: { eq: ENTITY } }, limit: 1 }
				})).entity.rows[0];
				assert.ok(entA !== undefined);
				assert.ok(
					yield* Effect.flip(
						hrManager.act({ 'entity.update': [{ target: entA, set: { confidential: true } }] })
					)
				);
				const [link] = (yield* storedQuery(t, {
					entity_hr_controller: { where: { entity_id: { eq: ENTITY } }, limit: 1 }
				})).entity_hr_controller.rows;
				assert.ok(link);
				yield* hrManager.act({ 'entity_hr_controller.delete': [{ target: link }] });
				yield* hrManager.act({
					'entity.update': [{ target: entA, set: { confidential: true } }]
				});
				const aliceImmediate = yield* query(t, entityHr, {
					entity: { fields: ['id'], limit: 10 },
					payslip: { fields: ['id'], limit: 10 }
				});
				assert.equal(aliceImmediate.entity.rows.length, 0);
				assert.equal(aliceImmediate.payslip.rows.length, 0);
				yield* t.run_due();
				const remainingLinks = (yield* storedQuery(t, {
					entity_hr_controller: { where: { entity_id: { eq: ENTITY } }, limit: 10 }
				})).entity_hr_controller.rows;
				assert.equal(remainingLinks.length, 0);
				yield* hrManager.act({
					'entity_hr_controller.create': [{ entity_id: ENTITY_CONF, user_id: ALICE_ID }]
				});
				const assigned = yield* query(t, entityHr, {
					obligation: { limit: 20 },
					entity: { limit: 10 }
				});
				assert.deepEqual(
					assigned.entity.rows.map((row) => row.id),
					[ENTITY_CONF]
				);
				assert.ok(assigned.obligation.rows.some((row) => row.id === task.id));
			}).pipe(
				Effect.provide(
					workspace({
						seed: (() => {
							const base = twoEntitySeed();
							return {
								...base,
								sys_user: [
									...(base.sys_user ?? []),
									{
										id: GLOBAL_HR_ID,
										name: 'Global HR',
										email: 'global.hr@example.com',
										team: 'hr_controller',
										admin: false
									},
									{
										id: L1_MGR_ID,
										name: 'L1 Manager',
										email: 'l1.mgr@example.com',
										team: 'manager',
										admin: false
									},
									{
										id: SUP_ID,
										name: 'Supervisor',
										email: 'sup@example.com',
										team: 'supervisor',
										admin: false
									},
									{
										id: SENIOR_ID,
										name: 'Senior Mgmt',
										email: 'senior@example.com',
										team: 'senior_management',
										admin: false
									},
									{
										id: EXEC_USER_ID,
										name: 'Confidential Exec',
										email: 'exec@example.com',
										team: 'employee',
										admin: false
									},
									{
										id: EXEC_MANAGER_ID,
										name: 'Confidential Manager',
										email: 'exec.manager@example.com',
										team: 'production_manager',
										admin: false
									}
								],
								entity: [
									...(base.entity ?? []),
									{
										id: ENTITY_CONF,
										code: 'CONF',
										name: 'Entity Alpha - CONFIDENTIAL',
										confidential: true,
										settings_code: 'MY',
										time_zone: 'Asia/Kuala_Lumpur'
									}
								],
								entity_change: [
									...(base.entity_change ?? []),
									{
										id: idOf('entity_change', uuid(224)),
										entity_id: ENTITY_CONF,
										effective_from: '2025-12-01'
									}
								],
								pay_group: [
									...(base.pay_group ?? []),
									{
										...(base.pay_group?.[0] ?? {}),
										id: PAY_GROUP_CONF,
										entity_id: ENTITY_CONF,
										name: 'Confidential Monthly'
									}
								],
								employee_profile: [
									...(base.employee_profile ?? []),
									{
										id: EXEC_PERSON,
										user_id: EXEC_USER_ID,
										name: 'Confidential Executive',
										true_as_of: '2026-01-01',
										date_of_birth: '1980-01-15',
										gender: 'MALE'
									},
									{
										id: idOf('employee_profile', uuid(227)),
										user_id: EXEC_MANAGER_ID,
										name: 'Confidential Manager',
										true_as_of: '2026-01-01',
										date_of_birth: '1975-03-03',
										gender: 'FEMALE'
									}
								],
								employment: [
									...(base.employment ?? []),
									{
										id: EXEC_EMP,
										employee_id: EXEC_PERSON,
										entity_id: ENTITY_CONF,
										employee_number: 'CONF-0001',
										effective_range: { from: '2026-01-01', to: null }
									},
									// the exec's direct manager works in the same company
									{
										id: idOf('employment', uuid(228)),
										employee_id: idOf('employee_profile', uuid(227)),
										entity_id: ENTITY_CONF,
										employee_number: 'CONF-0002',
										effective_range: { from: '2026-01-01', to: null }
									}
								],
								contract_terms: [
									...(base.contract_terms ?? []),
									{
										...(base.contract_terms?.[0] ?? {}),
										id: idOf('contract_terms', uuid(225)),
										employment_id: EXEC_EMP,
										effective_from: '2026-01-01',
										pay_group_id: PAY_GROUP_CONF,
										rate: { amount: 28000, unit: 'MONTHLY' }
									}
								],
								statutory_parameters: [
									...(base.statutory_parameters ?? []),
									{
										id: idOf('statutory_parameters', uuid(226)),
										employment_id: EXEC_EMP,
										effective_from: '2026-01-01',
										parameters: { residency_status: 'CITIZEN' }
									}
								]
							};
						})(),
						now: '2026-04-20T02:00:00.000Z'
					})
				)
			)
	);

	it.live(
		'caps regular wages, adds a bonus and creates one remittance when the run is closed',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				yield* syncAll(t);
				const admin = yield* t.as(t.admin);
				yield* admin.act({
					'adhoc_catalog_entry.create': [
						{
							employment_id: EMP_A,
							catalog_code: 'BONUS',
							quantity: '1000',
							incurred_on: PlainDate.make('2026-11-15'),
							description: 'Statutory AW bonus'
						}
					]
				});
				yield* admin.act({
					'payroll_run.create': [{ entity_id: ENTITY, period: '2026-11' }]
				});
				yield* settled(t);
				const slip = (yield* storedQuery(t, {
					payslip: { limit: 5 }
				})).payslip.rows[0];
				assert.ok(slip !== undefined);
				// Regular wages are 7500 plus a 900 allowance. The cap is 8200. Add the full bonus.
				const assessed = 8200 + 1000;
				assert.equal(Number(slip.gross_earnings), 9400);
				assert.equal(Number(slip.employee_statutory), assessed * 0.08);
				assert.equal(Number(slip.net_pay), 9400 - assessed * 0.08);
				assert.equal(Number(slip.employer_cost), assessed * 0.06);
				const beforeClosed = (yield* storedQuery(t, {
					obligation: { limit: 20 }
				})).obligation.rows.find((row) => row.occurrence_key.startsWith('ZZ:REMIT:'));
				assert.equal(beforeClosed, undefined);
				const runRow = (yield* storedQuery(t, { payroll_run: { limit: 5 } })).payroll_run.rows[0];
				assert.ok(runRow !== undefined);
				yield* closed(t, runRow);
				const tasks = (yield* storedQuery(t, { obligation: { limit: 20 } })).obligation.rows.filter(
					(row) => row.occurrence_key.startsWith('ZZ:REMIT:')
				);
				assert.deepEqual(
					tasks.map((row) => row.title),
					['Remit 1288']
				);
			}).pipe(
				Effect.provide(
					workspace({
						seed: lawWith(
							pack(
								'ZZ',
								'Asia/Singapore',
								{ ...packTerms(7500), allowances: { SUA: { amount: 900 } } },
								{},
								[],
								[]
							),
							{
								statutory_contribution_catalog: {
									TAX: null,
									FUND: {
										employee_amount:
											'return (ctx.subtotals.ADDITIONAL_WAGES - Math.max(ctx.subtotals.ORDINARY_WAGES - 8200, 0)) * 0.08;',
										employer_amount:
											'return (ctx.subtotals.ADDITIONAL_WAGES - Math.max(ctx.subtotals.ORDINARY_WAGES - 8200, 0)) * 0.06;'
									}
								},
								registered_effect: {
									REMIT: {
										name: 'Remit',
										description: 'One consolidated payment per run.',
										lookup: {},
										source_collection: 'payroll_run',
										events: ['update'],
										target_collection: 'obligation',
										target_action: 'create',
										condition: "return ctx.entry.state === 'CLOSED';",
										reads: {
											payslip: {
												where: { payroll_run_id: { eq: { var: 'ctx.entry.id' } } },
												fields: ['employee_statutory', 'employer_cost'],
												limit: 100
											}
										},
										effects: `const total = sum(ctx.reads.payslip.map(s => Number(s.employee_statutory) + Number(s.employer_cost)));
						return [{entity_id:ctx.entry.entity_id, title:'Remit '+String(total), due_on:ctx.entry.pay_date,occurrence_key:'ZZ:REMIT:'+ctx.entry.id}];`
									}
								}
							}
						),
						now: '2026-11-25T02:00:00.000Z'
					})
				)
			)
	);

	it.live(
		'encashes leave using the higher of the exact payout and the rounded daily rate times the days',
		() =>
			Effect.gen(function* () {
				const t = yield* Company;

				const admin = yield* t.as(t.admin);
				// The first daily rate rounds up, the second rounds down.
				yield* admin.act({
					'leave_catalog_entry.create': [
						{
							...leaveCreate({
								employment_id: EMP_A,
								catalog_code: 'ANNUAL_LEAVE',
								days: wholeDays('2026-11-12', '2026-11-13', '2026-11-16', '2026-11-17')
							}),
							encashment: true
						},
						{
							...leaveCreate({
								employment_id: EMP_B,
								catalog_code: 'ANNUAL_LEAVE',
								days: wholeDays(
									'2026-11-10',
									'2026-11-11',
									'2026-11-12',
									'2026-11-13',
									'2026-11-16',
									'2026-11-17'
								)
							}),
							encashment: true
						}
					]
				});
				yield* admin.act({
					'payroll_run.create': [{ entity_id: ENTITY, period: '2026-11' }]
				});
				yield* settled(t);
				const slips = (yield* storedQuery(t, {
					payslip: { limit: 10 }
				})).payslip.rows;
				const encashOf = (empId: string) => {
					const slip = slips.find((s) => s.employment_id === empId);
					const b = slip?.breakdown;
					const lines =
						typeof b === 'object' && b !== null && 'lines' in b && Array.isArray(b.lines)
							? b.lines
							: [];
					return lines
						.filter(
							(l): l is { readonly code: string; readonly amount: number } =>
								typeof l === 'object' &&
								l !== null &&
								'code' in l &&
								l.code === 'ANNUAL_LEAVE' &&
								'amount' in l &&
								typeof l.amount === 'number'
						)
						.reduce((sum, l) => sum + l.amount, 0);
				};
				assert.equal(encashOf(EMP_A), 738.48);
				assert.equal(encashOf(EMP_B), 922.71);
			}).pipe(
				Effect.provide(
					books({
						seed: (() => {
							const base = lawWith(pack('ZZ', 'Asia/Singapore', packTerms(4000), {}, [], []), {
								conversions: { rounding: { mode: 'HALF_UP', scale: 2, day_rate: 'AMOUNT' } },
								leave_catalog: {
									ANNUAL_LEAVE: {
										payout: `const daily = ctx.day_rate;
 return Math.max(daily, round(daily, 0.01, 'HALF_UP')) * ctx.entry.quantity;`
									}
								}
							});
							return {
								...base,
								employee_profile: [
									...(base.employee_profile ?? []),
									{
										id: PERSON_B,
										name: 'Downward Floor Test',
										true_as_of: '2024-01-01',
										date_of_birth: '1990-01-01',
										gender: 'FEMALE'
									}
								],
								employee_balance: [
									...(base.employee_balance ?? []),
									{
										id: idOf('employee_balance', uuid(233)),
										employee_id: PERSON_B,
										account: {}
									}
								],
								employment: [
									...(base.employment ?? []).map((e) => ({
										...e,
										effective_range: { from: '2024-01-01', to: null }
									})),
									{
										id: EMP_B,
										employee_id: PERSON_B,
										entity_id: ENTITY,
										employee_number: 'SG-0002',
										effective_range: { from: '2024-01-01', to: null }
									}
								],
								contract_terms: [
									...(base.contract_terms ?? []).map((c) => ({
										...c,
										effective_from: '2024-01-01'
									})),
									{
										...(base.contract_terms?.[0] ?? {}),
										id: idOf('contract_terms', uuid(231)),
										employment_id: EMP_B,
										effective_from: '2024-01-01',
										rate: { amount: 3332, unit: 'MONTHLY' }
									}
								],
								statutory_parameters: [
									...(base.statutory_parameters ?? []).map((p) => ({
										...p,
										effective_from: '2024-01-01'
									})),
									{
										id: idOf('statutory_parameters', uuid(232)),
										employment_id: EMP_B,
										effective_from: '2024-01-01',
										parameters: { residency_status: 'CITIZEN' }
									}
								]
							};
						})(),
						now: '2026-11-18T02:00:00.000Z'
					})
				)
			)
	);
});
