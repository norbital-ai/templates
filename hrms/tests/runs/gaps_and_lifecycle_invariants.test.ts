// End-to-end verification of:
// 1. Direct-manager leave/claim approval routing via sys_team.parent
// 2. Employee self-service modification of past (PAID-period) leaves under requestReview + payroll amendment
// 3. SG SHARED_PARENTAL_LEAVE_EXHAUSTED registered effect (balance hits 0 -> MSF obligation once)
// 4. Fixed-term / contractor contract_renewal automation (60-day notice window, idempotent obligations + notices)
// 5. Payroll run lifecycle & ordering invariants (unpaid prior blocks next on-cycle, pay order, batch create,
//    backfill, delete/rerun idempotence, and guaranteed newcomer back-pay once prior month is PAID).
import assert from 'node:assert/strict';
import { describe, it } from '@effect/vitest';
import { PlainDate } from '@norbital-ai/fuselage';
import { JobResult, TestWorkspace, type Kit } from '@norbital-ai/fuselage-cli/test';
import { Effect } from 'effect';
import { idOf, objectValue } from '../../src/lib/reads.ts';
import { pay, run, slip } from '../amendment_kit.ts';
import { verify } from '../integrity_oracle.ts';
import {
	ENTITY,
	PAY_GROUP,
	agreedTerms,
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
const EMPLOYEE = idOf('employee_profile', uuid(4));
type Seed = ReturnType<typeof pack>;

const must = <T>(value: T | undefined, label = 'value'): T => {
	if (value === undefined) throw new Error(`Expected ${label}`);
	return value;
};

describe('direct-manager team hierarchy routing & employee past-leave edits', () => {
	const ME_USER = idOf('sys_user', uuid(801));
	const LEAD_A_USER = idOf('sys_user', uuid(802));
	const LEAD_B_USER = idOf('sys_user', uuid(803));
	const HR_USER = idOf('sys_user', uuid(804));
	const TEAM_LEAD_A = idOf('sys_team', 'lead_a');
	const TEAM_LEAD_B = idOf('sys_team', 'lead_b');
	const TEAM_LINE_A = idOf('sys_team', 'line_a');

	const base = pack('MY', 'Asia/Kuala_Lumpur', packTerms(3000, 'MANUAL_LABOUR'), {}, [], []);
	const hierarchySeed: Seed = {
		...base,
		// Lead A works in the same company: a direct manager decides only for their own company's staff
		employee_profile: [
			...(base.employee_profile ?? []).map((row) => ({ ...row, user_id: ME_USER })),
			{ id: uuid(811), user_id: LEAD_A_USER, name: 'Direct Lead A', gender: 'FEMALE' }
		],
		employee_balance: [
			...(base.employee_balance ?? []),
			{ id: uuid(815), employee_id: uuid(811), account: {} }
		],
		employment: [
			...(base.employment ?? []),
			{
				id: uuid(812),
				employee_id: uuid(811),
				entity_id: ENTITY,
				employee_number: 'LA1',
				effective_range: { from: '2025-01-01', to: null },
				service_started_on: '2025-01-01'
			}
		],
		contract_terms: [
			...(base.contract_terms ?? []),
			{
				id: uuid(813),
				employment_id: uuid(812),
				effective_from: '2025-01-01',
				engagement: 'EMPLOYEE',
				pay_group_id: PAY_GROUP,
				...agreedTerms(5000, 'NON_MANUAL')
			}
		],
		statutory_parameters: [
			...(base.statutory_parameters ?? []),
			{
				id: uuid(814),
				employment_id: uuid(812),
				effective_from: '2025-01-01',
				parameters: { marital_status: 'SINGLE', residency_status: 'CITIZEN' }
			}
		],
		sys_team: [
			{ id: TEAM_LEAD_A, name: 'Line A Supervisor', policies: ['employee', 'supervisor'] },
			{ id: TEAM_LEAD_B, name: 'Line B Supervisor', policies: ['employee', 'supervisor'] },
			{ id: TEAM_LINE_A, name: 'Line A Staff', parent: TEAM_LEAD_A, policies: ['employee'] },
			{ id: idOf('sys_team', 'hr_controller'), name: 'HQ Payroll HR', policies: ['hr_controller'] },
			{ id: idOf('sys_team', 'hr_manager'), name: 'HR Manager', policies: ['hr_manager'] }
		],
		sys_user: [
			{
				id: ME_USER,
				name: 'Line A Worker',
				email: 'worker@example.test',
				kind: 'staff',
				team: TEAM_LINE_A
			},
			{
				id: LEAD_A_USER,
				name: 'Direct Lead A',
				email: 'leada@example.test',
				kind: 'staff',
				team: TEAM_LEAD_A
			},
			{
				id: LEAD_B_USER,
				name: 'Other Lead B',
				email: 'leadb@example.test',
				kind: 'staff',
				team: TEAM_LEAD_B
			},
			{
				id: HR_USER,
				name: 'Payroll HR',
				email: 'hr@example.test',
				kind: 'staff',
				team: idOf('sys_team', 'hr_controller')
			}
		]
	};

	it.live(
		'routes leave requests strictly to the direct parent supervisor team and lets employees modify past PAID-period leaves via approval',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				yield* syncAll(t);
				const me = yield* t.as(yield* t.sign_in('worker@example.test'));
				const leadA = yield* t.as(yield* t.sign_in('leada@example.test'));
				const leadB = yield* t.as(yield* t.sign_in('leadb@example.test'));
				const hr = yield* t.as(yield* t.sign_in('hr@example.test'));

				// Pay April with 2 days NPL (09-10 Apr, Thu-Fri) first
				const submitted = yield* me.act({
					'leave_catalog_entry.create': [
						leaveCreate({
							entity_id: ENTITY,
							employment_id: EMPLOYMENT,
							catalog_code: 'NPL',
							days: wholeDays('2026-04-09', '2026-04-10')
						})
					]
				});
				assert.ok(submitted.kind === 'pending_approval');
				const reqId = submitted.request_id;

				// Neither an unrelated supervisor (Line B) nor HR may decide Line A's request
				for (const other of [leadB, hr])
					assert.ok(
						(yield* Effect.flip(other.approvals.decide(reqId, { decision: 'approve' }))) !==
							undefined
					);

				// The direct parent supervisor (Line A) alone approves
				yield* leadA.approvals.decide(reqId, { decision: 'approve' });
				yield* t.run_due();

				// Pay April (deducts 2d NPL = -200)
				yield* pay(t, '2026-04');
				const aprBefore = yield* slip(t, '2026-04', EMPLOYEE);
				assert.equal(
					aprBefore.breakdown.checkpoints.find((c) => c.code === 'PAID_BASIC')?.value,
					2800
				);

				// Employee now modifies their own PAST (PAID-period) leave: convert NPL -> MEDICAL_LEAVE!
				const existing = must(
					(yield* storedQuery(t, { leave_catalog_entry: { limit: 5 } })).leave_catalog_entry
						.rows[0],
					'existing leave'
				);
				const editRes = yield* me.act({
					'leave_catalog_entry.update': [
						{
							target: { id: existing.id, revision: existing.revision },
							set: { catalog_code: 'MEDICAL_LEAVE' }
						}
					]
				});
				assert.ok(editRes.kind === 'pending_approval');
				const editReqId = editRes.request_id;

				// Still routes strictly to direct manager (Lead A), NOT Lead B
				assert.ok(
					(yield* Effect.flip(leadB.approvals.decide(editReqId, { decision: 'approve' }))) !==
						undefined
				);
				yield* leadA.approvals.decide(editReqId, { decision: 'approve' });
				yield* t.run_due();

				// Paid April stands unchanged; May carries the exact +200 NPL refund!
				yield* pay(t, '2026-05');
				const may = yield* slip(t, '2026-05', EMPLOYEE);
				const nplRefund = may.breakdown.lines
					.filter((l) => l.period === '2026-04' && l.code === 'NPL' && l.party === 'EMPLOYEE')
					.reduce((s, l) => s + (l.direction === 'ADD' ? l.amount : -l.amount), 0);
				assert.equal(Math.round(nplRefund * 100), 20000);

				const hard = (yield* verify(storedReader(t), '2026-05-31')).filter((f) =>
					f.invariant.startsWith('H')
				);
				assert.deepEqual(hard, []);
			}).pipe(Effect.provide(workspace({ seed: hierarchySeed, now: '2026-05-28T02:00:00.000Z' })))
	);
});

describe('SG SHARED_PARENTAL_LEAVE_EXHAUSTED registered effect & statutory parameter config', () => {
	const sgBase = pack(
		'SG',
		'Asia/Singapore',
		packTerms(4000, 'EMPLOYEE'),
		{
			shared_parental_leave_weeks: 1,
			family: [
				{
					relation: 'CHILD',
					born_on: '2026-02-01',
					// ignored: SG SPL reads ONLY statutory_parameters.shared_parental_leave_weeks (single source of truth)
					allocations: { SHARED_PARENTAL_LEAVE: 99 }
				}
			]
		},
		[],
		[]
	);

	it.live(
		'uses working days (weeks * normal_days_per_week), ignores dependant.allocations, and raises one MSF obligation when balance hits 0',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				yield* syncAll(t);
				const admin = yield* t.as(t.admin);

				// Verify exact entitled balance = 1 week * 5 working days = 5 days (not 99 from allocations, not 7 calendar days)
				const bal = (yield* storedQuery(t, { employee_balance: { limit: 1 } })).employee_balance
					.rows[0];
				const splWindows = objectValue(
					objectValue(objectValue(bal?.account).leave).SHARED_PARENTAL_LEAVE
				);
				const win = Object.values(splWindows)[0];
				assert.equal(Number(objectValue(win).entitled), 5);

				// Take 4 of 5 working days -> balance remaining = 1 (> 0) -> no exhausted obligation
				yield* admin.act({
					'leave_catalog_entry.create': [
						leaveCreate({
							entity_id: ENTITY,
							employment_id: EMPLOYMENT,
							catalog_code: 'SHARED_PARENTAL_LEAVE',
							days: [
								...wholeDays('2026-03-02'),
								...wholeDays('2026-03-03'),
								...wholeDays('2026-03-04'),
								...wholeDays('2026-03-05')
							]
						})
					]
				});
				yield* t.run_due();

				const midTasks = (yield* storedQuery(t, { obligation: { limit: 100 } })).obligation.rows;
				assert.equal(
					midTasks.filter((row) =>
						row.occurrence_key.startsWith('SG:SHARED_PARENTAL_LEAVE_EXHAUSTED:')
					).length,
					0
				);

				// Take the 5th (final) working day -> balance reaches 0 -> exactly one MSF exhausted obligation!
				yield* admin.act({
					'leave_catalog_entry.create': [
						leaveCreate({
							entity_id: ENTITY,
							employment_id: EMPLOYMENT,
							catalog_code: 'SHARED_PARENTAL_LEAVE',
							days: wholeDays('2026-03-06')
						})
					]
				});
				yield* t.run_due();

				const endTasks = (yield* storedQuery(t, { obligation: { limit: 100 } })).obligation.rows;
				const exhausted = endTasks.filter((row) =>
					row.occurrence_key.startsWith('SG:SHARED_PARENTAL_LEAVE_EXHAUSTED:')
				);
				assert.equal(exhausted.length, 1);
				assert.equal(String(exhausted[0]?.due_on), '2026-06-06');
			}).pipe(Effect.provide(workspace({ seed: sgBase, now: '2026-03-10T02:00:00.000Z' })))
	);

	it.live(
		'defaults to 50/50 working-day split when blank (10w pool from 1 Apr 2026 -> 5w * 5d = 25d) and clamps pre-Apr births at 6w',
		() =>
			Effect.gen(function* () {
				const sgAprDefault = pack(
					'SG',
					'Asia/Singapore',
					packTerms(4000, 'EMPLOYEE'),
					{ family: [{ relation: 'CHILD', born_on: '2026-04-05' }] },
					[],
					[]
				);
				const defaultEntitled = yield* Effect.gen(function* () {
					const t = yield* TestWorkspace;
					yield* syncAll(t);
					const bal = (yield* storedQuery(t, { employee_balance: { limit: 1 } })).employee_balance
						.rows[0];
					const splWindows = objectValue(
						objectValue(objectValue(bal?.account).leave).SHARED_PARENTAL_LEAVE
					);
					return Number(objectValue(Object.values(splWindows)[0]).entitled);
				}).pipe(Effect.provide(workspace({ seed: sgAprDefault, now: '2026-04-10T02:00:00.000Z' })));
				assert.equal(defaultEntitled, 25);

				// Pre-Apr 2026 birth with shared_parental_leave_weeks = 8 clamps to 6 weeks * 5 working days = 30d
				const sgPreAprClamped = pack(
					'SG',
					'Asia/Singapore',
					packTerms(4000, 'EMPLOYEE'),
					{
						shared_parental_leave_weeks: 8,
						family: [{ relation: 'CHILD', born_on: '2026-02-01' }]
					},
					[],
					[]
				);
				const clampedEntitled = yield* Effect.gen(function* () {
					const t = yield* TestWorkspace;
					yield* syncAll(t);
					const bal = (yield* storedQuery(t, { employee_balance: { limit: 1 } })).employee_balance
						.rows[0];
					const splWindows = objectValue(
						objectValue(objectValue(bal?.account).leave).SHARED_PARENTAL_LEAVE
					);
					return Number(objectValue(Object.values(splWindows)[0]).entitled);
				}).pipe(
					Effect.provide(workspace({ seed: sgPreAprClamped, now: '2026-03-10T02:00:00.000Z' }))
				);
				assert.equal(clampedEntitled, 30);

				// the pool is the child's, not the day's: a birth before 1 Apr 2026 keeps 6 weeks after it (3w * 5d),
				// and one before the parent's 3 months of service opens nothing
				const entitledOn = (born_on: string) =>
					Effect.gen(function* () {
						const t = yield* TestWorkspace;
						yield* syncAll(t);
						const bal = (yield* storedQuery(t, { employee_balance: { limit: 1 } })).employee_balance
							.rows[0];
						const opened = objectValue(objectValue(bal?.account).leave).SHARED_PARENTAL_LEAVE;
						return opened === undefined
							? 0
							: Number(objectValue(Object.values(objectValue(opened))[0]).entitled);
					}).pipe(
						Effect.provide(
							workspace({
								seed: pack(
									'SG',
									'Asia/Singapore',
									packTerms(4000, 'EMPLOYEE'),
									{ family: [{ relation: 'CHILD', born_on }] },
									[],
									[]
								),
								now: '2026-04-10T02:00:00.000Z'
							})
						)
					);
				assert.equal(yield* entitledOn('2026-02-01'), 15);
				assert.equal(yield* entitledOn('2025-02-01'), 0);
			})
	);
});

describe('contract_renewal automation for fixed-term and contractor stints', () => {
	const base = pack('MY', 'Asia/Kuala_Lumpur', packTerms(3000, 'MANUAL_LABOUR'), {}, [], []);
	const contractorSeed: Seed = {
		...base,
		contract_terms: (base.contract_terms ?? []).map((row) => ({
			...row,
			engagement: 'CONTRACTOR',
			signed_contract_period: { from: '2025-07-01', to: '2026-06-15' }
		}))
	};

	it.live(
		'creates a deduplicated renewal obligation within 60 days of contract expiry and stays silent when > 60 days away',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				const admin = yield* t.as(t.admin);

				// On 2026-05-01, expiry 2026-06-15 is 45 days away (<= 60d) -> raises 1 obligation
				yield* admin.run('contract_renewal', {}, JobResult);
				yield* t.run_due();
				const first = (yield* storedQuery(t, { obligation: { limit: 50 } })).obligation.rows.filter(
					(row) => row.occurrence_key.startsWith('CONTRACT_RENEWAL:')
				);
				assert.equal(first.length, 1);
				assert.equal(String(first[0]?.due_on), '2026-06-15');
				assert.equal(first[0]?.employee_id, EMPLOYEE);

				// Idempotent re-run creates no duplicate
				yield* admin.run('contract_renewal', {}, JobResult);
				yield* t.run_due();
				const second = (yield* storedQuery(t, {
					obligation: { limit: 50 }
				})).obligation.rows.filter((row) => row.occurrence_key.startsWith('CONTRACT_RENEWAL:'));
				assert.equal(second.length, 1);
			}).pipe(Effect.provide(workspace({ seed: contractorSeed, now: '2026-05-01T02:00:00.000Z' })))
	);

	it.live('raises nothing when contract expiry is more than 60 days away', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			const admin = yield* t.as(t.admin);
			yield* admin.run('contract_renewal', {}, JobResult);
			yield* t.run_due();
			const tasks = (yield* storedQuery(t, { obligation: { limit: 50 } })).obligation.rows.filter(
				(row) => row.occurrence_key.startsWith('CONTRACT_RENEWAL:')
			);
			assert.equal(tasks.length, 0);
		}).pipe(Effect.provide(workspace({ seed: contractorSeed, now: '2026-03-01T02:00:00.000Z' })))
	);

	it.live(
		'raises nothing when the stint already has a recorded exit date (effective_range.to)',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				const admin = yield* t.as(t.admin);
				yield* admin.run('contract_renewal', {}, JobResult);
				yield* t.run_due();
				const tasks = (yield* storedQuery(t, { obligation: { limit: 50 } })).obligation.rows.filter(
					(row) => row.occurrence_key.startsWith('CONTRACT_RENEWAL:')
				);
				assert.equal(tasks.length, 0);
			}).pipe(
				Effect.provide(
					workspace({
						seed: {
							...contractorSeed,
							employment: (contractorSeed.employment ?? []).map((row) => ({
								...row,
								effective_range: { from: '2025-07-01', to: '2026-06-15' },
								exit_ground: 'END_OF_CONTRACT',
								reason: 'Expiry of term contracts'
							}))
						},
						now: '2026-05-01T02:00:00.000Z'
					})
				)
			)
	);

	it.live(
		'raises nothing when a later contract_terms row already renews or converts to permanent',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				const admin = yield* t.as(t.admin);
				yield* admin.run('contract_renewal', {}, JobResult);
				yield* t.run_due();
				const tasks = (yield* storedQuery(t, { obligation: { limit: 50 } })).obligation.rows.filter(
					(row) => row.occurrence_key.startsWith('CONTRACT_RENEWAL:')
				);
				assert.equal(tasks.length, 0);
			}).pipe(
				Effect.provide(
					workspace({
						seed: {
							...contractorSeed,
							contract_terms: [
								...(contractorSeed.contract_terms ?? []).map((row) => ({
									...row,
									signed_contract_period: { from: '2025-07-01', to: '2026-06-30' }
								})),
								{
									id: uuid(714),
									employment_id: contractorSeed.employment?.[0]?.id ?? EMPLOYMENT,
									effective_from: '2026-07-01',
									signed_contract_period: { from: '2026-07-01', to: '2027-06-30' }
								}
							]
						},
						now: '2026-05-15T02:00:00.000Z'
					})
				)
			)
	);

	it.live(
		'ending a contract waives its open CONTRACT_RENEWAL task; cancelling the exit clears stale exit fields and reopens it',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				const admin = yield* t.as(t.admin);
				yield* admin.run('contract_renewal', {}, JobResult);
				yield* t.run_due();
				const opened = (yield* storedQuery(t, {
					obligation: { limit: 50 }
				})).obligation.rows.filter((row) => row.occurrence_key.startsWith('CONTRACT_RENEWAL:'));
				assert.equal(opened.length, 1);
				assert.equal(opened[0]?.state, 'OPEN');

				const stint = must(
					(yield* storedQuery(t, { employment: { limit: 5 } })).employment.rows[0],
					'stint'
				);
				yield* admin.act({
					'employment.update': [
						{
							target: { id: stint.id, revision: stint.revision },
							set: {
								effective_range: {
									from: stint.effective_range.from,
									to: PlainDate.make('2026-06-15')
								},
								exit_ground: 'END_OF_CONTRACT',
								reason: 'Expiry of term contracts'
							}
						}
					]
				});
				yield* t.run_due();
				const afterEnd = (yield* storedQuery(t, {
					obligation: { limit: 50 }
				})).obligation.rows.filter((row) => row.occurrence_key.startsWith('CONTRACT_RENEWAL:'));
				assert.equal(afterEnd[0]?.state, 'WAIVED');

				const endedStint = must(
					(yield* storedQuery(t, { employment: { limit: 5 } })).employment.rows[0],
					'endedStint'
				);
				yield* admin.act({
					'employment.update': [
						{
							target: { id: endedStint.id, revision: endedStint.revision },
							set: {
								effective_range: { from: endedStint.effective_range.from, to: null }
							}
						}
					]
				});
				yield* t.run_due();
				const reopenedStint = must(
					(yield* storedQuery(t, { employment: { limit: 5 } })).employment.rows[0],
					'reopenedStint'
				);
				assert.equal(reopenedStint.exit_ground ?? null, null);
				assert.equal(reopenedStint.reason ?? null, null);
				const afterCancel = (yield* storedQuery(t, {
					obligation: { limit: 50 }
				})).obligation.rows.filter((row) => row.occurrence_key.startsWith('CONTRACT_RENEWAL:'));
				assert.equal(afterCancel[0]?.state, 'OPEN');
			}).pipe(Effect.provide(workspace({ seed: contractorSeed, now: '2026-05-01T02:00:00.000Z' })))
	);

	it.live('renewing a contract in contract_terms waives its open CONTRACT_RENEWAL task', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			const admin = yield* t.as(t.admin);
			yield* admin.run('contract_renewal', {}, JobResult);
			yield* t.run_due();
			const opened = (yield* storedQuery(t, { obligation: { limit: 50 } })).obligation.rows.filter(
				(row) => row.occurrence_key.startsWith('CONTRACT_RENEWAL:')
			);
			assert.equal(opened.length, 1);
			assert.equal(opened[0]?.state, 'OPEN');

			const stint = must(
				(yield* storedQuery(t, { employment: { limit: 5 } })).employment.rows[0],
				'stint'
			);
			yield* admin.act({
				'contract_terms.create': [
					{
						employment_id: stint.id,
						effective_from: PlainDate.make('2026-07-01'),
						signed_contract_period: {
							from: PlainDate.make('2026-07-01'),
							to: PlainDate.make('2027-06-30')
						}
					}
				]
			});
			yield* t.run_due();
			const afterRenew = (yield* storedQuery(t, {
				obligation: { limit: 50 }
			})).obligation.rows.filter((row) => row.occurrence_key.startsWith('CONTRACT_RENEWAL:'));
			assert.equal(afterRenew[0]?.state, 'WAIVED');
		}).pipe(
			Effect.provide(
				workspace({
					seed: {
						...contractorSeed,
						contract_terms: (contractorSeed.contract_terms ?? []).map((row) => ({
							...row,
							signed_contract_period: { from: '2025-07-01', to: '2026-06-30' }
						}))
					},
					now: '2026-05-15T02:00:00.000Z'
				})
			)
		)
	);
});

describe('payroll run lifecycle invariant fuzzing & newcomer back-pay guarantee', () => {
	const base = pack('MY', 'Asia/Kuala_Lumpur', packTerms(2000, 'MANUAL_LABOUR'), {}, [], []);
	const newcomerSeed: Seed = {
		...base,
		employment: (base.employment ?? []).map((row) => ({
			...row,
			effective_range: { from: '2026-04-15', to: null }
		})),
		contract_terms: (base.contract_terms ?? []).map((row) => ({
			...row,
			effective_from: '2026-04-15',
			// Signed AFTER April pay date (2026-04-24) -> April pays nothing, May pays April back-pay!
			signed_on: '2026-04-28'
		})),
		statutory_parameters: (base.statutory_parameters ?? []).map((row) => ({
			...row,
			effective_from: '2026-04-15'
		}))
	};

	it.live(
		'blocks running May while April is UNPAID, blocks batch [Apr, May], and guarantees newcomer back-pay once April is PAID (including delete/rerun)',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				const admin = yield* t.as(t.admin);

				// Batch-creating [Apr, May] ON_CYCLE in one write is refused
				const batchRefused = yield* Effect.flip(
					admin.act({
						'payroll_run.create': [
							{ entity_id: ENTITY, period: '2026-04', kind: 'ON_CYCLE' },
							{ entity_id: ENTITY, period: '2026-05', kind: 'ON_CYCLE' }
						]
					})
				);
				assert.equal(keyOf(batchRefused), 'errors.payroll_run_prior_unpaid');

				// Run April (UNPAID): newcomer signed 28 Apr -> April pays nothing (0 slips or RM0)
				yield* run(t, '2026-04');
				// Trying to run May while April is UNPAID MUST be refused!
				const mayWhileUnpaid = yield* Effect.flip(run(t, '2026-05'));
				assert.equal(keyOf(mayWhileUnpaid), 'errors.payroll_run_prior_unpaid');

				// Mark April PAID -> now May runs and MUST carry April newcomer back-pay!
				const aprRun = must(
					(yield* storedQuery(t, {
						payroll_run: { where: { period: { eq: '2026-04' } }, limit: 1 }
					})).payroll_run.rows[0],
					'aprRun'
				);
				yield* admin.act({ 'payroll_run.update': [{ target: aprRun, set: { state: 'PAID' } }] });
				yield* t.run_due();

				yield* run(t, '2026-05');
				const may1 = yield* slip(t, '2026-05');
				const aprBackPay1 = may1.breakdown.lines
					.filter((l) => l.back_pay_period === '2026-04' && l.party === 'EMPLOYEE')
					.reduce((s, l) => s + (l.direction === 'ADD' ? l.amount : -l.amount), 0);
				assert.ok(
					aprBackPay1 > 1000,
					`Expected April newcomer back-pay > 1000, got ${aprBackPay1}`
				);

				// Delete UNPAID May and re-run -> MUST produce exact same net & back-pay!
				const mayRun = yield* current(
					t,
					'payroll_run',
					idOf(
						'payroll_run',
						must(
							(yield* storedQuery(t, {
								payroll_run: { where: { period: { eq: '2026-05' } }, limit: 1 }
							})).payroll_run.rows[0],
							'mayRun'
						).id
					)
				);
				yield* admin.act({ 'payroll_run.delete': [{ target: mayRun }] });
				yield* t.run_due();

				yield* pay(t, '2026-05');
				const may2 = yield* slip(t, '2026-05');
				assert.equal(may2.net, may1.net);
				const aprBackPay2 = may2.breakdown.lines
					.filter((l) => l.back_pay_period === '2026-04' && l.party === 'EMPLOYEE')
					.reduce((s, l) => s + (l.direction === 'ADD' ? l.amount : -l.amount), 0);
				assert.equal(aprBackPay2, aprBackPay1);

				// Backfilling March behind April/May is refused
				assert.equal(keyOf(yield* Effect.flip(run(t, '2026-03'))), 'errors.payroll_run_later_ran');
			}).pipe(
				Effect.provide(
					workspace({
						seed: {
							...newcomerSeed,
							pay_group: (newcomerSeed.pay_group ?? []).map((row) => ({
								...row,
								payment_schedule: { ...objectValue(row.payment_schedule), pay_cutoff_day: 21 }
							}))
						},
						now: '2026-05-28T02:00:00.000Z'
					})
				)
			)
	);
});
