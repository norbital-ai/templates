// The Work board's schedule mode: upload & approval RBAC isolation.
// - A Team Leader can read narrow own-entity scheduling metadata and upload/edit/delete roster days,
//   which are held for the Production Manager's (Supervisor's) approval; a day a payroll run priced is HR's.
// - A Production Manager (Supervisor) can read narrow own-entity scheduling metadata and approve held
//   schedules, but cannot directly mutate rosters.
// - A regular Employee sees only self-service (own records only).
// - NONE of Employee, Team Leader, or Production Manager can access HR Controller (`hr_controller`) OR read
//   any other employee's profile PII (`employee_profile`), salary (`contract_terms`), payslips, payroll runs,
//   loans, claims, balances, or cross-company/confidential records.
import assert from 'node:assert/strict';
import { describe, it } from '@effect/vitest';
import { Instant, PlainDate } from '@norbital-ai/fuselage';
import { JobResult, TestWorkspace } from '@norbital-ai/fuselage-cli/test';
import { Effect } from 'effect';
import { idOf } from '../../src/lib/reads.ts';
import { amendments, dropped, pay, run, slip } from '../amendment_kit.ts';
import {
	ENTITY,
	PAY_GROUP,
	REST,
	WORK,
	agreedTerms,
	keyOf,
	pack,
	packTerms,
	query,
	refusal,
	storedQuery,
	uuid,
	withSister,
	workspace
} from '../kit.ts';

const NOW = '2026-08-15T02:00:00.000Z';

const USER_WORKER = idOf('sys_user', uuid(3));
const USER_LEADER = idOf('sys_user', uuid(301));
const USER_APPROVER = idOf('sys_user', uuid(302));
const USER_SISTER = idOf('sys_user', uuid(303));

const PROF_WORKER = idOf('employee_profile', uuid(4));
const PROF_LEADER = idOf('employee_profile', uuid(401));
const PROF_APPROVER = idOf('employee_profile', uuid(402));
const PROF_SISTER = idOf('employee_profile', uuid(403));

const EMP_WORKER = idOf('employment', uuid(6));
const EMP_LEADER = idOf('employment', uuid(601));
const EMP_APPROVER = idOf('employment', uuid(602));
const EMP_SISTER = idOf('employment', uuid(603));

const SISTER_ENTITY = idOf('entity', uuid(900));
const SISTER_PG = idOf('pay_group', uuid(908));

// two planned days of the worker's: the August run prices the first, a team leader deletes the second
const PRICED_DAY = '2026-08-03';
const LOOSE_DAY = '2026-08-04';

const buildSeed = () => {
	const base = withSister(
		pack(
			'MY',
			'Asia/Kuala_Lumpur',
			packTerms(3000, 'MANUAL_LABOUR'),
			{},
			[
				{ date: PRICED_DAY, shift: WORK, hours: 8 },
				{ date: LOOSE_DAY, shift: WORK, hours: 8 }
			],
			[]
		)
	);
	return {
		...base,
		sys_team: [
			{ id: 'employee', name: 'Employee', policies: ['employee'] },
			{
				id: 'production_manager',
				name: 'Production Manager',
				policies: ['employee', 'supervisor']
			},
			{
				id: 'team_leader',
				name: 'Team Leader',
				parent: 'production_manager',
				policies: ['employee', 'team_leader']
			},
			{ id: 'hr_manager', name: 'HR Manager', policies: ['hr_manager'] }
		],
		sys_user: [
			...(base.sys_user ?? []).map((u) => ({ ...u, team: 'employee' })),
			{
				id: USER_LEADER,
				name: 'Team Leader',
				email: 'leader@example.test',
				kind: 'staff',
				team: 'team_leader'
			},
			{
				id: USER_APPROVER,
				name: 'Production Manager',
				email: 'approver@example.test',
				kind: 'staff',
				team: 'production_manager'
			},
			{
				id: USER_SISTER,
				name: 'Sister Worker',
				email: 'sister@example.test',
				kind: 'staff',
				team: 'employee'
			}
		],
		employee_profile: [
			...(base.employee_profile ?? []),
			{
				id: PROF_LEADER,
				user_id: USER_LEADER,
				name: 'Team Leader',
				date_of_birth: '1980-01-01',
				gender: 'MALE',
				identity_number: '800101-01-1111',
				bank: {
					bank_name: 'Bank',
					bank_code: '001',
					bank_account_number: '2',
					bank_account_name: 'Team Leader'
				}
			},
			{
				id: PROF_APPROVER,
				user_id: USER_APPROVER,
				name: 'Production Manager',
				date_of_birth: '1985-05-05',
				gender: 'MALE',
				identity_number: '850505-05-5555',
				bank: {
					bank_name: 'Bank',
					bank_code: '001',
					bank_account_number: '3',
					bank_account_name: 'Production Manager'
				}
			},
			{
				id: PROF_SISTER,
				user_id: USER_SISTER,
				name: 'Sister Worker',
				date_of_birth: '1991-02-02',
				gender: 'FEMALE',
				identity_number: '910202-02-2222',
				bank: {
					bank_name: 'Bank',
					bank_code: '001',
					bank_account_number: '4',
					bank_account_name: 'Sister Worker'
				}
			}
		],
		employee_balance: [
			...(base.employee_balance ?? []),
			{ id: uuid(501), employee_id: PROF_LEADER, account: {} },
			{ id: uuid(502), employee_id: PROF_APPROVER, account: {} },
			{ id: uuid(503), employee_id: PROF_SISTER, account: {} }
		],
		employment: [
			...(base.employment ?? []),
			{
				id: EMP_LEADER,
				employee_id: PROF_LEADER,
				entity_id: ENTITY,
				employee_number: 'TL1',
				effective_range: { from: '2025-01-01', to: null },
				service_started_on: '2025-01-01'
			},
			{
				id: EMP_APPROVER,
				employee_id: PROF_APPROVER,
				entity_id: ENTITY,
				employee_number: 'PM1',
				effective_range: { from: '2025-01-01', to: null },
				service_started_on: '2025-01-01'
			},
			{
				id: EMP_SISTER,
				employee_id: PROF_SISTER,
				entity_id: SISTER_ENTITY,
				employee_number: 'SW1',
				effective_range: { from: '2025-01-01', to: null },
				service_started_on: '2025-01-01'
			}
		],
		contract_terms: [
			...(base.contract_terms ?? []),
			{
				id: uuid(1401),
				employment_id: EMP_LEADER,
				effective_from: '2025-01-01',
				engagement: 'EMPLOYEE',
				pay_group_id: PAY_GROUP,
				...agreedTerms(5000, 'NON_MANUAL')
			},
			{
				id: uuid(1402),
				employment_id: EMP_APPROVER,
				effective_from: '2025-01-01',
				engagement: 'EMPLOYEE',
				pay_group_id: PAY_GROUP,
				...agreedTerms(12000, 'NON_MANUAL')
			},
			{
				id: uuid(1403),
				employment_id: EMP_SISTER,
				effective_from: '2025-01-01',
				engagement: 'EMPLOYEE',
				pay_group_id: SISTER_PG,
				...agreedTerms(8000, 'NON_MANUAL')
			}
		],
		statutory_parameters: [
			...(base.statutory_parameters ?? []),
			{
				id: uuid(1501),
				employment_id: EMP_LEADER,
				effective_from: '2025-01-01',
				parameters: { marital_status: 'SINGLE', residency_status: 'CITIZEN' }
			},
			{
				id: uuid(1502),
				employment_id: EMP_APPROVER,
				effective_from: '2025-01-01',
				parameters: { marital_status: 'SINGLE', residency_status: 'CITIZEN' }
			},
			{
				id: uuid(1503),
				employment_id: EMP_SISTER,
				effective_from: '2025-01-01',
				parameters: { marital_status: 'SINGLE', residency_status: 'CITIZEN' }
			}
		]
	};
};

describe('Work board schedule upload, approval, and strict zero-leak RBAC', () => {
	it.live('kiosks cannot retrieve photos or former staff details', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			const kiosk = yield* t.as(t.member(['kiosk']));
			const request = {
				employee_profile: { output: 'kiosk', fields: ['name'], limit: 100 }
			} as const;
			assert.ok(
				(yield* query(t, kiosk, request)).employee_profile.rows.some((r) => r.id === PROF_WORKER)
			);
			const gallery = yield* query(t, kiosk, {
				employee_profile: {
					output: 'faces',
					fields: ['face_embedding', 'face_templates'],
					limit: 100
				}
			});
			assert.equal(
				gallery.employee_profile.rows.length,
				0,
				'no unapproved profiles in face matching'
			);
			t.clock.set('2026-08-16T00:00:00.000Z');
			assert.ok(
				!(yield* query(t, kiosk, request)).employee_profile.rows.some((r) => r.id === PROF_WORKER)
			);
			const denied = yield* refusal(
				kiosk.act({
					'roster_entry.create': [
						{
							employment_id: EMP_WORKER,
							work_date: PlainDate.make('2026-08-07'),
							actual_worked_intervals: [{ start: Instant.make('2026-08-07T01:00:00.000Z') }]
						}
					]
				})
			);
			assert.ok(
				['forbidden', 'not_found'].includes(denied.code) ||
					denied.key === 'errors.entity_not_assigned',
				denied.message
			);
			const nested: Parameters<typeof kiosk.query>[0] = JSON.parse(
				JSON.stringify({
					entity: {
						output: 'kiosk',
						fields: ['name'],
						limit: 10,
						employment: { fields: ['id'], employee_id: { fields: ['face_photo'] } }
					}
				})
			);
			assert.equal(
				(yield* Effect.result(kiosk.query(nested)))._tag,
				'Failure',
				'no photos via company'
			);
			for (const field of [
				'phone',
				'email',
				'face_embedding',
				'face_templates',
				'face_enrollment_status',
				'face_photo',
				'face_enrolled_at'
			]) {
				const raw: Parameters<typeof kiosk.query>[0] = JSON.parse(
					JSON.stringify({ employee_profile: { output: 'kiosk', fields: [field], limit: 5 } })
				);
				assert.equal((yield* Effect.result(kiosk.query(raw)))._tag, 'Failure');
			}
		}).pipe(
			Effect.provide(
				workspace({
					seed: {
						...buildSeed(),
						employment: buildSeed().employment.map((r) =>
							r.id === EMP_WORKER
								? { ...r, effective_range: { from: '2025-01-01', to: '2026-08-15' } }
								: r
						)
					},
					now: NOW
				})
			)
		)
	);
	it.live('schedule reads withhold the run identifier, private notes and leave reason', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			const leader = yield* t.as(t.member(['employee', 'team_leader'], { id: USER_LEADER }));
			const before = yield* query(t, leader, {
				employment: {
					output: 'schedule',
					fields: ['id'],
					limit: 100,
					roster_entry: { fields: ['work_date'], limit: 1 }
				}
			});
			assert.ok(before.employment.rows.some((r) => r.id === EMP_WORKER));
			assert.ok(
				before.employment.rows.every((r) => r.roster_entry.length === 0),
				'unpriced entries never lock a roster'
			);
			yield* pay(t, '2026-08');
			for (const [policy, id] of [
				['team_leader', USER_LEADER],
				['supervisor', USER_APPROVER]
			] as const) {
				const caller = yield* t.as(t.member(['employee', policy], { id }));
				const readable = [];
				for (const [model, output, field] of [
					['roster_entry', 'schedule', 'payroll_run_id'],
					['roster_entry', 'schedule', 'findings'],
					['roster_entry', 'schedule', 'consent'],
					['leave_catalog_entry', 'kiosk', 'catalog_code'],
					['leave_catalog_entry', 'kiosk', 'evidence_file']
				] as const) {
					const request: Parameters<typeof caller.query>[0] = JSON.parse(
						JSON.stringify({ [model]: { output, fields: [field], limit: 5 } })
					);
					if ((yield* Effect.result(caller.query(request)))._tag === 'Success')
						readable.push([model, field]);
				}
				assert.deepEqual(readable, []);
				const board = yield* query(t, caller, {
					employment: {
						output: 'schedule',
						fields: ['id'],
						limit: 100,
						roster_entry: {
							where: {
								work_date: { gte: PlainDate.make('2026-08-01'), lte: PlainDate.make('2026-08-31') }
							},
							fields: ['work_date'],
							limit: 1
						}
					},
					leave_catalog_entry: {
						output: 'kiosk',
						fields: ['employment_id'],
						leave_catalog_entry_day: { fields: ['part', 'incurred_on'] },
						limit: 100
					}
				});
				const locked = board.employment.rows.filter((r) => r.roster_entry.length > 0);
				assert.deepEqual(
					locked.map((r) => r.id),
					[EMP_WORKER]
				);
				assert.ok(locked.every((r) => r.roster_entry.every((day) => !('payroll_run_id' in day))));
			}
		}).pipe(Effect.provide(workspace({ seed: buildSeed(), now: NOW })))
	);
	it.live('scoped HR cannot launch workspace-wide personnel jobs', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			for (const policy of ['hr_controller', 'entity_hr_controller'] as const) {
				const caller = yield* t.as(t.member([policy], { id: USER_SISTER }));
				for (const job of ['contract_renewal', 'ledger', 'late_notice'] as const)
					assert.equal(
						(yield* Effect.result(caller.run(job, {}, JobResult)))._tag,
						'Failure',
						policy + ' ' + job
					);
			}
		}).pipe(Effect.provide(workspace({ seed: buildSeed(), now: NOW })))
	);
	it.live(
		'team_leader and supervisor cannot read other employees’ profiles, salaries, payslips, payroll runs, or sister companies',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				// Run and pay a payroll month so real payslips and payroll_runs exist in the DB
				yield* pay(t, '2026-08');

				const leader = yield* t.as(
					t.member(['employee', 'team_leader'], { id: USER_LEADER, teams: ['team_leader'] })
				);
				const approver = yield* t.as(
					t.member(['employee', 'supervisor'], { id: USER_APPROVER, teams: ['production_manager'] })
				);
				const worker = yield* t.as(
					t.member(['employee'], { id: USER_WORKER, teams: ['employee'] })
				);

				for (const [label, caller, ownProfId] of [
					['team_leader', leader, PROF_LEADER, EMP_LEADER],
					['supervisor', approver, PROF_APPROVER, EMP_APPROVER],
					['employee', worker, PROF_WORKER, EMP_WORKER]
				] as const) {
					// 1. employee_profile: strictly own row only — zero other employees' profiles!
					const profs = yield* query(t, caller, {
						employee_profile: { fields: ['name', 'email', 'identity_number'], limit: 100 }
					});
					assert.deepEqual(
						profs.employee_profile.rows.map((r) => r.id),
						[ownProfId],
						`${label} must see ONLY their own employee_profile`
					);

					assert.ok(
						yield* Effect.flip(caller.query({ contract_terms: { limit: 10 } })),
						label + ' denied contract_terms'
					);
					assert.ok(
						yield* Effect.flip(caller.query({ statutory_parameters: { limit: 10 } })),
						label + ' denied statutory_parameters'
					);
					assert.ok(
						yield* Effect.flip(caller.query({ payslip: { limit: 10 } })),
						label + ' denied payslip'
					);
					assert.ok(
						yield* Effect.flip(caller.query({ payroll_run: { limit: 10 } })),
						label + ' denied payroll_run'
					);
					assert.ok(
						yield* Effect.flip(caller.query({ obligation: { limit: 10 } })),
						label + ' denied obligation'
					);
					assert.ok(
						yield* Effect.flip(caller.query({ employee_balance: { limit: 10 } })),
						label + ' denied employee_balance'
					);
					assert.ok(
						yield* Effect.flip(caller.query({ ledger_entry: { limit: 10 } })),
						label + ' denied ledger_entry'
					);
					assert.ok(
						yield* Effect.flip(caller.query({ loan_catalog_entry: { limit: 10 } })),
						label + ' denied loan_catalog_entry'
					);
					assert.ok(
						yield* Effect.flip(caller.query({ employment: { limit: 10 } })),
						label + ' denied employment'
					);
					assert.ok(
						yield* Effect.flip(caller.query({ claim_catalog_entry: { limit: 10 } })),
						label + ' denied claim_catalog_entry'
					);
					assert.ok(
						yield* Effect.flip(caller.query({ leave_catalog_entry: { limit: 10 } })),
						label + ' denied leave_catalog_entry'
					);
					// 6. kiosk output on employee_profile & contract_terms MUST be denied!
					const deniedKioskProfile = yield* Effect.flip(
						caller.query({ employee_profile: { output: 'kiosk', fields: ['name'], limit: 10 } })
					);
					assert.ok(
						deniedKioskProfile !== undefined,
						`${label} must be denied kiosk employee_profile`
					);
				}

				// 7. Team leader & supervisor can read own-entity `employment` (`schedule` output) — NEVER sister company!
				for (const [label, caller] of [
					['team_leader', leader],
					['supervisor', approver]
				] as const) {
					const stints = yield* query(t, caller, {
						employment: {
							output: 'schedule',
							fields: ['employee_number', 'entity_id'],
							employee_id: { fields: ['name'] },
							limit: 100
						}
					});
					const numbers = stints.employment.rows.map((r) => r.employee_number).toSorted();
					assert.deepEqual(
						numbers,
						['PM1', 'TL1', 'W1'],
						`${label} sees own company staff numbers/names only (never sister SW1)`
					);
					// Attempting to request salary (`rate`) via `schedule` output MUST fail at runtime too!
					const rawRateQuery: Parameters<typeof caller.query>[0] = JSON.parse(
						JSON.stringify({
							employment: {
								output: 'schedule',
								fields: ['employee_number'],
								terms: { fields: ['rate'] },
								limit: 10
							}
						})
					);
					const deniedRate = yield* Effect.flip(caller.query(rawRateQuery));
					assert.ok(deniedRate !== undefined, `${label} cannot select rate via schedule output`);

					// Attempting to request PII (`identity_number`) via `schedule` output MUST fail at runtime too!
					const rawPiiQuery: Parameters<typeof caller.query>[0] = JSON.parse(
						JSON.stringify({
							employment: {
								output: 'schedule',
								fields: ['employee_number'],
								employee_id: { fields: ['identity_number'] },
								limit: 10
							}
						})
					);
					const deniedPii = yield* Effect.flip(caller.query(rawPiiQuery));
					assert.ok(
						deniedPii !== undefined,
						`${label} cannot select identity_number via schedule output`
					);
				}

				// 8. A regular employee CANNOT read `employment` `schedule` output at all!
				const workerDeniedSchedule = yield* Effect.flip(
					worker.query({
						employment: { output: 'schedule', fields: ['employee_number'], limit: 10 }
					})
				);
				assert.ok(
					workerDeniedSchedule !== undefined,
					'normal employee cannot read schedule output'
				);
			}).pipe(Effect.provide(workspace({ seed: buildSeed(), now: NOW })))
	);

	it.live(
		'the day sheet of a team leader and of a supervisor names the crew member and finds the company’s time zone',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				for (const member of [
					t.member(['employee', 'team_leader'], { id: USER_LEADER, teams: ['team_leader'] }),
					t.member(['employee', 'supervisor'], { id: USER_APPROVER, teams: ['production_manager'] })
				]) {
					const caller = yield* t.as(member);
					// the reads of `roster_entry/+representation.svelte` for a viewer who is not HR
					const { employment, entity } = yield* query(t, caller, {
						employment: {
							output: 'schedule',
							where: { id: { eq: EMP_WORKER } },
							fields: ['entity_id', 'employee_number', 'effective_range'],
							limit: 1,
							employee_id: { fields: ['name'] },
							terms: { fields: ['effective_from', 'shift_pattern_id', 'clears'], limit: 10 }
						},
						entity: { output: 'self_service', fields: ['time_zone', 'settings_code'], limit: 10 }
					});
					const stint = employment.rows[0];
					assert.ok(stint?.employee_id?.name);
					const company = entity.rows.find((row) => row.id === stint.entity_id);
					assert.ok(company);
					const { jurisdiction } = yield* query(t, caller, {
						jurisdiction: {
							output: 'kiosk',
							where: { code: { eq: company.settings_code } },
							fields: ['timezone'],
							limit: 1
						}
					});
					assert.equal(company.time_zone ?? jurisdiction.rows[0]?.timezone, 'Asia/Kuala_Lumpur');
				}
			}).pipe(Effect.provide(workspace({ seed: buildSeed(), now: NOW })))
	);

	it.live(
		'team_leader schedule upload is held for Production Manager (supervisor) approval; cross-company & actual punches are refused',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				const leader = yield* t.as(
					t.member(['employee', 'team_leader'], { id: USER_LEADER, teams: ['team_leader'] })
				);
				const approver = yield* t.as(
					t.member(['employee', 'supervisor'], { id: USER_APPROVER, teams: ['production_manager'] })
				);
				const worker = yield* t.as(
					t.member(['employee'], { id: USER_WORKER, teams: ['employee'] })
				);

				// 1. Cross-company upload by team_leader MUST be refused
				const crossCompany = yield* refusal(
					leader.act({
						'roster_entry.create': [
							{
								employment_id: EMP_SISTER,
								work_date: PlainDate.make('2026-08-20'),
								shift_definition_id: idOf('shift_definition', WORK)
							}
						]
					})
				);
				assert.ok(
					crossCompany.code === 'forbidden' || crossCompany.code === 'not_found',
					`expected cross-company upload refused, got ${crossCompany.code}`
				);

				// 2. Writing clock punches (`actual_worked_intervals`) by team_leader MUST be refused
				const punchesDenied = yield* refusal(
					leader.act({
						'roster_entry.create': [
							{
								employment_id: EMP_WORKER,
								work_date: PlainDate.make('2026-08-20'),
								shift_definition_id: idOf('shift_definition', WORK),
								actual_worked_intervals: [
									{
										start: Instant.make('2026-08-20T00:00:00.000Z'),
										end: Instant.make('2026-08-20T08:00:00.000Z')
									}
								]
							}
						]
					})
				);
				assert.equal(punchesDenied.code, 'forbidden');

				// 3. Normal employee & supervisor (approver) CANNOT create roster_entry directly
				for (const caller of [worker, approver]) {
					const denied = yield* refusal(
						caller.act({
							'roster_entry.create': [
								{
									employment_id: EMP_WORKER,
									work_date: PlainDate.make('2026-08-20'),
									shift_definition_id: idOf('shift_definition', WORK)
								}
							]
						})
					);
					assert.equal(denied.code, caller === worker ? 'not_found' : 'forbidden');
				}

				// 4. Team Leader uploads schedule via roster_entry.import -> HELD for Production Manager approval!
				const uploaded = yield* leader.act({
					'roster_entry.import': {
						on_conflict: 'update',
						rows: [
							{
								employment_id: EMP_WORKER,
								work_date: PlainDate.make('2026-08-20'),
								shift_definition_id: idOf('shift_definition', WORK)
							}
						]
					}
				});
				assert.ok(
					uploaded.kind === 'pending_approval' && uploaded.request_id !== undefined,
					'schedule upload must be held for approval'
				);

				// A normal employee CANNOT approve the schedule
				const workerApproveDenied = yield* Effect.flip(
					worker.approvals.decide(uploaded.request_id, { decision: 'approve' })
				);
				assert.ok(workerApproveDenied !== undefined, 'normal employee cannot approve schedules');

				// 5. The Production Manager approves the held request -> schedule commits!
				yield* approver.approvals.decide(uploaded.request_id, { decision: 'approve' });

				const afterApprove = yield* storedQuery(t, {
					roster_entry: { where: { work_date: { eq: PlainDate.make('2026-08-20') } }, limit: 10 }
				});
				assert.equal(afterApprove.roster_entry.rows.length, 1);
				assert.equal(afterApprove.roster_entry.rows[0]?.employment_id, EMP_WORKER);

				// 6. Second upload rejected by Production Manager -> provisional row is completely rolled back!
				const uploaded2 = yield* leader.act({
					'roster_entry.import': {
						on_conflict: 'update',
						rows: [
							{
								employment_id: EMP_WORKER,
								work_date: PlainDate.make('2026-08-21'),
								shift_definition_id: idOf('shift_definition', WORK)
							}
						]
					}
				});
				assert.ok(uploaded2.kind === 'pending_approval' && uploaded2.request_id !== undefined);
				yield* approver.approvals.decide(uploaded2.request_id, {
					decision: 'reject',
					reason: 'Wrong shift'
				});
				const afterReject = yield* storedQuery(t, {
					roster_entry: { where: { work_date: { eq: PlainDate.make('2026-08-21') } }, limit: 10 }
				});
				assert.equal(
					afterReject.roster_entry.rows.length,
					0,
					'rejected schedule must be rolled back'
				);
			}).pipe(Effect.provide(workspace({ seed: buildSeed(), now: NOW })))
	);

	it.live(
		'team_leader deletes are held for Production Manager approval; a day a payroll run priced is refused as HR’s to correct',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				const leader = yield* t.as(
					t.member(['employee', 'team_leader'], { id: USER_LEADER, teams: ['team_leader'] })
				);
				const approver = yield* t.as(
					t.member(['employee', 'supervisor'], { id: USER_APPROVER, teams: ['production_manager'] })
				);
				const worker = yield* t.as(
					t.member(['employee'], { id: USER_WORKER, teams: ['employee'] })
				);
				const dayOn = (date: Parameters<typeof PlainDate.make>[0]) =>
					storedQuery(t, {
						roster_entry: { where: { work_date: { eq: PlainDate.make(date) } }, limit: 1 }
					}).pipe(Effect.map(({ roster_entry }) => roster_entry.rows[0]));

				// 1. A team leader's delete is held for the Production Manager; the day stays until approved
				const loose = yield* dayOn(LOOSE_DAY);
				assert.ok(loose !== undefined);
				const held = yield* leader.act({ 'roster_entry.delete': [{ target: loose }] });
				assert.ok(
					held.kind === 'pending_approval' && held.request_id !== undefined,
					'a team leader delete must be held for approval'
				);
				assert.ok((yield* dayOn(LOOSE_DAY)) !== undefined, 'a held delete changes nothing yet');
				const workerApproveDenied = yield* Effect.flip(
					worker.approvals.decide(held.request_id, { decision: 'approve' })
				);
				assert.ok(workerApproveDenied !== undefined, 'normal employee cannot approve schedules');
				yield* approver.approvals.decide(held.request_id, { decision: 'approve' });
				assert.equal(yield* dayOn(LOOSE_DAY), undefined, 'the approved delete removes the day');

				// 2. Once the August run has priced a day, the team leader may neither change nor delete it
				yield* pay(t, '2026-08');
				const priced = yield* dayOn(PRICED_DAY);
				assert.ok(priced !== undefined && priced.payroll_run_id != null, 'the run priced the day');
				const changed = yield* refusal(
					leader.act({
						'roster_entry.update': [
							{ target: priced, set: { shift_definition_id: idOf('shift_definition', REST) } }
						]
					})
				);
				assert.equal(keyOf(changed), 'errors.roster_day_priced');
				const deleted = yield* refusal(leader.act({ 'roster_entry.delete': [{ target: priced }] }));
				assert.equal(keyOf(deleted), 'errors.roster_day_priced');
			}).pipe(Effect.provide(workspace({ seed: buildSeed(), now: NOW })))
	);

	it.live(
		'a held roster day is locked for its team leader until the Production Manager asks for changes; the next save resubmits',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				const leader = yield* t.as(
					t.member(['employee', 'team_leader'], { id: USER_LEADER, teams: ['team_leader'] })
				);
				const approver = yield* t.as(
					t.member(['employee', 'supervisor'], { id: USER_APPROVER, teams: ['production_manager'] })
				);
				const dayOn = (date: Parameters<typeof PlainDate.make>[0]) =>
					storedQuery(t, {
						roster_entry: { where: { work_date: { eq: PlainDate.make(date) } }, limit: 1 }
					}).pipe(Effect.map(({ roster_entry }) => roster_entry.rows[0]));
				const shiftOf = (shift: string) => idOf('shift_definition', shift);

				const day = yield* dayOn(LOOSE_DAY);
				assert.ok(day !== undefined);
				const held = yield* leader.act({
					'roster_entry.update': [{ target: day, set: { shift_definition_id: shiftOf(REST) } }]
				});
				assert.ok(held.kind === 'pending_approval' && held.request_id !== undefined);
				// while it waits, the team leader cannot change the day again
				const waiting = yield* dayOn(LOOSE_DAY);
				assert.ok(waiting !== undefined);
				const locked = yield* refusal(
					leader.act({
						'roster_entry.update': [
							{ target: waiting, set: { shift_definition_id: shiftOf(WORK) } }
						]
					})
				);
				assert.match(locked.message, /Under approval/);
				// asked for changes, the team leader's next save goes back into the same request
				yield* approver.approvals.decide(held.request_id, {
					decision: 'request_changes',
					reason: 'Keep the morning shift this week'
				});
				const asked = yield* dayOn(LOOSE_DAY);
				assert.ok(asked !== undefined);
				const resubmitted = yield* leader.act({
					'roster_entry.update': [{ target: asked, set: { shift_definition_id: shiftOf(WORK) } }]
				});
				assert.ok(resubmitted.kind === 'pending_approval');
				assert.equal(resubmitted.request_id, held.request_id);
				yield* approver.approvals.decide(held.request_id, { decision: 'approve' });
				assert.equal((yield* dayOn(LOOSE_DAY))?.shift_definition_id, shiftOf(WORK));
			}).pipe(Effect.provide(workspace({ seed: buildSeed(), now: NOW })))
	);

	it.live(
		'a roster change waiting for approval is not in the payroll run, which prices the approved day; rejected, it leaves that day in force',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				const leader = yield* t.as(
					t.member(['employee', 'team_leader'], { id: USER_LEADER, teams: ['team_leader'] })
				);
				const approver = yield* t.as(
					t.member(['employee', 'supervisor'], { id: USER_APPROVER, teams: ['production_manager'] })
				);
				const dayOn = (date: Parameters<typeof PlainDate.make>[0]) =>
					storedQuery(t, {
						roster_entry: { where: { work_date: { eq: PlainDate.make(date) } }, limit: 1 }
					}).pipe(Effect.map(({ roster_entry }) => roster_entry.rows[0]));

				// the month as approved, priced once and the run deleted, so the team leader may change it
				const first = yield* run(t, '2026-08');
				const approved = yield* slip(t, '2026-08', PROF_WORKER);
				yield* dropped(t, first);

				// a changed day and a deleted day, each held for the Production Manager
				const changing = yield* dayOn(PRICED_DAY);
				const deleting = yield* dayOn(LOOSE_DAY);
				assert.ok(changing !== undefined && deleting !== undefined);
				const changed = yield* leader.act({
					'roster_entry.update': [
						{ target: changing, set: { shift_definition_id: idOf('shift_definition', REST) } }
					]
				});
				const deleted = yield* leader.act({ 'roster_entry.delete': [{ target: deleting }] });
				assert.ok(changed.kind === 'pending_approval' && changed.request_id !== undefined);
				assert.ok(deleted.kind === 'pending_approval' && deleted.request_id !== undefined);
				// the board's own read carries the request on each held day: what its cells mark
				const board = yield* query(t, approver, {
					roster_entry: { output: 'schedule', fields: ['work_date'], limit: 100 }
				});
				assert.deepEqual(
					board.roster_entry.rows.flatMap((row) =>
						row.$approval == null
							? []
							: [
									`${String(row.work_date)} ${row.$approval.pending_delete === true ? 'delete' : 'change'}`
								]
					),
					['2026-08-03 change', '2026-08-04 delete']
				);

				// the run prices both days as approved. It cannot seal a day a request holds, so its period stays open
				const during = yield* run(t, '2026-08');
				assert.equal((yield* slip(t, '2026-08', PROF_WORKER)).net, approved.net);
				assert.equal((yield* dayOn(PRICED_DAY))?.payroll_run_id, null);
				assert.equal((yield* dayOn(LOOSE_DAY))?.payroll_run_id, null);
				const open = (yield* amendments(t)).filter((row) => row.payroll_run_id === null);
				assert.deepEqual(
					open.map((row) => [row.employee_id, row.period]),
					[[PROF_WORKER, '2026-08']]
				);
				yield* dropped(t, during);

				// rejected, both days stand as approved, and the run prices them as before
				yield* approver.approvals.decide(changed.request_id, {
					decision: 'reject',
					reason: 'Keep the day shift'
				});
				yield* approver.approvals.decide(deleted.request_id, {
					decision: 'reject',
					reason: 'Keep the day'
				});
				yield* t.run_due();
				assert.equal((yield* dayOn(PRICED_DAY))?.shift_definition_id, WORK);
				assert.ok((yield* dayOn(LOOSE_DAY)) !== undefined);
				const second = yield* run(t, '2026-08');
				assert.equal((yield* slip(t, '2026-08', PROF_WORKER)).net, approved.net);
				assert.equal((yield* dayOn(PRICED_DAY))?.payroll_run_id, second.id);
				assert.equal((yield* dayOn(LOOSE_DAY))?.payroll_run_id, second.id);
			}).pipe(Effect.provide(workspace({ seed: buildSeed(), now: NOW })))
	);

	it.live(
		"a held upload is in no run: not the next cycle's days, and not a day this run would pay",
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				const leader = yield* t.as(
					t.member(['employee', 'team_leader'], { id: USER_LEADER, teams: ['team_leader'] })
				);
				const held = (dates: readonly Parameters<typeof PlainDate.make>[0][]) =>
					leader
						.act({
							'roster_entry.import': {
								on_conflict: 'update',
								rows: dates.map((date) => ({
									employment_id: EMP_WORKER,
									work_date: PlainDate.make(date),
									shift_definition_id: idOf('shift_definition', WORK)
								}))
							}
						})
						.pipe(Effect.map((made) => made.kind));
				// August attends 21 July to 20 August: from 21 August a day is September's
				assert.equal(yield* held(['2026-08-21', '2026-08-25', '2026-08-31']), 'pending_approval');
				const august = yield* run(t, '2026-08');
				const { roster_entry } = yield* storedQuery(t, {
					roster_entry: {
						where: { payroll_run_id: { eq: august.id } },
						fields: ['work_date'],
						limit: 10
					}
				});
				assert.deepEqual(roster_entry.rows.map((row) => String(row.work_date)).toSorted(), [
					PRICED_DAY,
					LOOSE_DAY
				]);
				const before = yield* slip(t, '2026-08', PROF_WORKER);
				yield* dropped(t, august);

				assert.equal(yield* held(['2026-08-10']), 'pending_approval');
				yield* run(t, '2026-08');
				assert.deepEqual(yield* slip(t, '2026-08', PROF_WORKER), before);
			}).pipe(
				Effect.provide(
					workspace({
						seed: {
							...buildSeed(),
							// the sister's payroll as the pack's; the company's attends to the 20th
							pay_group: (
								[
									[PAY_GROUP, ENTITY, 21],
									[SISTER_PG, SISTER_ENTITY, 1]
								] as const
							).map(([id, entity_id, pay_cutoff_day]) => ({
								id,
								entity_id,
								name: 'Monthly',
								payment_schedule: {
									frequency: 'MONTHLY',
									business_day: 'PREVIOUS',
									non_working_weekdays: [0, 6],
									short_month: 'LAST_DAY',
									pay_cutoff_day,
									pay_days: [25]
								}
							}))
						},
						now: NOW
					})
				)
			)
	);
});
