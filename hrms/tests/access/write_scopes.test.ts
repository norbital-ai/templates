// Who may write where: HR writes only what its companies hold, a row moved to another company is that company's too, a
// person asks only for themselves, the kiosk writes no roster entry itself (its punch is the server's call), and a loan
// is made only by HR. Synthetic: one `ZZ` company and a sister; no figure
// is under test.
import assert from 'node:assert/strict';
import { describe, it } from '@effect/vitest';
import { Instant, PlainDate } from '@norbital-ai/fuselage';
import type { ActFailure, ActRefused } from '@norbital-ai/fuselage/errors';
import { TestWorkspace } from '@norbital-ai/fuselage-cli/test';
import { Effect, Result } from 'effect';
import { idOf } from '../../src/lib/reads.ts';
import {
	EMPLOYMENT,
	ENTITY,
	WORK,
	current,
	keyOf,
	leaveCreate,
	pack,
	packTerms,
	refusal,
	uuid,
	wholeDays,
	withSecond,
	withSister,
	workspace
} from '../kit.ts';

const NOW = '2026-08-20T02:00:00.000Z';
const SISTER = idOf('entity', uuid(900));
const HOLIDAY = idOf('holiday', uuid(20));
const STINT = idOf('employment', EMPLOYMENT);
const base = withSister(
	pack(
		'ZZ',
		'Asia/Kuala_Lumpur',
		packTerms(3120),
		{},
		[],
		[{ date: '2026-12-25', kind: 'PUBLIC_HOLIDAY' }]
	)
);
describe('a row moved to another company', () => {
	// the second person works for the sister company, and is the pack company's HR controller: they read the sister
	// company only with the optional request permission. Ordinary employees cannot even link it.
	const second = withSecond(base);
	const seed = {
		...second,
		employment: (second.employment ?? []).map((row) =>
			row.id === uuid(906) ? { ...row, entity_id: SISTER } : row
		),
		entity_hr_controller: [{ id: uuid(71), entity_id: ENTITY, user_id: uuid(903) }]
	};

	it.live('is refused to an HR controller who does not hold that company', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			const hr = yield* t.as(
				t.member(['employee', 'entity_hr_controller'], {
					id: uuid(903),
					teams: ['entity_hr_controller']
				})
			);
			const target = yield* current(t, 'holiday', HOLIDAY);
			const moved = yield* refusal(
				hr.act({ 'holiday.update': [{ target, set: { entity_id: SISTER } }] })
			);
			assert.equal(moved.code, 'not_found');
			const linked = yield* t.as(
				t.member(['employee', 'requester', 'entity_hr_controller'], {
					id: uuid(903),
					teams: ['entity_hr_controller']
				})
			);
			const outside = yield* refusal(
				linked.act({ 'holiday.update': [{ target, set: { entity_id: SISTER } }] })
			);
			assert.equal(outside.key, 'errors.entity_not_assigned');
			// a change that keeps the row in the company it holds still passes
			const renamed = yield* hr.act({
				'holiday.update': [{ target, set: { name: 'Christmas Day' } }]
			});
			assert.equal(renamed.kind, 'committed');
		}).pipe(Effect.provide(workspace({ seed, now: NOW })))
	);
});

describe('a write outside its scope', () => {
	const HR = idOf('sys_user', uuid(72));
	const LOAN = idOf('loan_catalog_entry', uuid(80));
	const SCOPE = 'errors.entity_not_assigned';
	/** Refused as outside the writer's scope: by the grant's own rule, or before it, where the role that writes never reads the row. */
	const outside = ({ key, code }: ActRefused) => key === SCOPE || code === 'forbidden';
	type Write = Effect.Effect<unknown, ActFailure>;
	/** The ids of one company and its one person: the pack's own, or the sister company and the second person. */
	type Side = {
		readonly entity: number;
		readonly person: number;
		readonly balance: number;
		readonly stint: number;
	};
	const own: Side = { entity: 1, person: 4, balance: 5, stint: 6 };
	const sister: Side = { entity: 900, person: 904, balance: 905, stint: 906 };
	const second = withSecond(base);
	const seed = {
		...second,
		employment: (second.employment ?? []).map((row) =>
			row.id === uuid(sister.stint) ? { ...row, entity_id: SISTER } : row
		),
		sys_user: [
			...(second.sys_user ?? []),
			{ id: HR, name: 'HR', email: 'hr@example.test', kind: 'staff' }
		],
		entity_hr_controller: [{ id: uuid(71), entity_id: ENTITY, user_id: HR }],
		loan_catalog_entry: [
			{
				id: LOAN,
				entity_id: ENTITY,
				employment_id: EMPLOYMENT,
				catalog_code: 'LOAN_RECOVERY_FESTIVE_ADVANCE',
				quantity: 1200,
				repayment_period: { from: '2026-09-01', to: '2026-12-31' }
			}
		],
		claim_catalog_entry: [
			{
				id: uuid(81),
				entity_id: SISTER,
				employment_id: uuid(sister.stint),
				catalog_code: 'MEDICAL_CLAIM',
				quantity: 40,
				incurred_on: '2026-08-05'
			}
		],
		leave_catalog_entry: [
			{
				id: uuid(82),
				entity_id: SISTER,
				employment_id: uuid(sister.stint),
				catalog_code: 'ANNUAL_LEAVE'
			}
		],
		leave_catalog_entry_day: [
			{ id: uuid(83), leave_entry_id: uuid(82), incurred_on: '2026-08-06', part: 'AM' },
			{ id: uuid(84), leave_entry_id: uuid(82), incurred_on: '2026-08-06', part: 'PM' }
		]
	};

	it.live('is refused to HR by each scope, and the same write in its own company is not', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			// the manager role reads every company and writes nothing: each refusal is the write's own scope, no hidden row
			const hr = yield* t.as(t.member(['manager', 'entity_hr_controller'], { id: HR }));
			const nobody = yield* t.as(t.member(['manager', 'entity_hr_controller'], { id: uuid(73) }));
			const writes = Effect.fnUntraced(function* (on: Side) {
				const entity_id = idOf('entity', uuid(on.entity));
				const employment_id = idOf('employment', uuid(on.stint));
				const employee_id = idOf('employee_profile', uuid(on.person));
				const balance_id = idOf('employee_balance', uuid(on.balance));
				const company = yield* current(t, 'entity', entity_id);
				const person = yield* current(t, 'employee_profile', employee_id);
				const balance = yield* current(t, 'employee_balance', balance_id);
				const loan = yield* current(t, 'loan_catalog_entry', LOAN);
				return {
					'the company itself': hr.act({
						'entity.update': [{ target: company, set: { representative_name: 'Representative' } }]
					}),
					"a company's row": hr.act({
						'holiday.create': [
							{ entity_id, date: PlainDate.make('2026-11-02'), name: 'Founding day' }
						]
					}),
					"a stint's row": hr.act({
						'roster_entry.create': [{ employment_id, work_date: PlainDate.make('2026-08-21') }]
					}),
					"a stint's leave or claim": hr.act({
						'claim_catalog_entry.create': [
							{
								entity_id,
								employment_id,
								catalog_code: 'MEDICAL_CLAIM',
								quantity: '10',
								incurred_on: PlainDate.make('2026-08-03')
							}
						]
					}),
					'a loan moved to a stint': hr.act({
						'loan_catalog_entry.update': [{ target: loan, set: { employment_id } }]
					}),
					'a person': hr.act({
						'employee_profile.update': [{ target: person, set: { address: 'Moved' } }]
					}),
					"a person's family": hr.act({
						'dependant.create': [
							{ employee_id, relation: 'CHILD', born_on: PlainDate.make('2020-01-01') }
						]
					}),
					"a person's balance": hr.act({
						'employee_balance.update': [
							{ target: balance, set: { kept_from: PlainDate.make('2026-01-01') } }
						]
					}),
					"a person's ledger": hr.act({
						'ledger_entry.create': [
							{
								balance_id,
								operation: 'ADD',
								account: 'leave',
								code: 'ANNUAL_LEAVE',
								amount: '1',
								unit: 'DAY',
								effective_on: PlainDate.make('2026-08-01')
							}
						]
					})
				};
			});
			for (const [scope, write] of Object.entries<Write>(yield* writes(sister)))
				assert.ok(outside(yield* refusal(write)), scope);
			for (const [scope, write] of Object.entries<Write>(yield* writes(own))) {
				const got = yield* Effect.result(write);
				assert.ok(
					!Result.isFailure(got) || got.failure._tag !== 'ActRefused' || !outside(got.failure),
					scope
				);
			}
			// a controller no company is assigned to makes nobody
			const made = nobody.act({
				'employee_profile.create': [{ name: 'New', true_as_of: PlainDate.make('2026-08-01') }]
			});
			assert.equal((yield* refusal(made)).key, SCOPE);
		}).pipe(Effect.provide(workspace({ seed, now: NOW })))
	);

	it.live('is refused to a person who asks for leave or a claim that is not their own', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			// the worker, who also reads everyone's: naming a colleague's stint is what is refused
			const me = yield* t.as(t.member(['manager', 'requester'], { id: uuid(3) }));
			const colleague = { entity_id: SISTER, employment_id: idOf('employment', uuid(906)) };
			const claim = yield* current(t, 'claim_catalog_entry', idOf('claim_catalog_entry', uuid(81)));
			const leave = yield* current(t, 'leave_catalog_entry', idOf('leave_catalog_entry', uuid(82)));
			for (const [key, write] of Object.entries<Write>({
				'errors.employee_own_claim_submit': me.act({
					'claim_catalog_entry.create': [
						{
							...colleague,
							catalog_code: 'MEDICAL_CLAIM',
							quantity: '10',
							incurred_on: PlainDate.make('2026-08-03')
						}
					]
				}),
				'errors.employee_own_claim_update': me.act({
					'claim_catalog_entry.update': [{ target: claim, set: { quantity: '10' } }]
				}),
				'errors.employee_own_leave_request': me.act({
					'leave_catalog_entry.create': [
						leaveCreate({
							...colleague,
							catalog_code: 'ANNUAL_LEAVE',
							days: wholeDays('2026-08-24')
						})
					]
				}),
				'errors.employee_own_leave_update': me.act({
					'leave_catalog_entry.update': [{ target: leave, set: { catalog_code: 'NPL' } }]
				})
			})) {
				const got = yield* refusal(write);
				assert.ok(got.key === key || got.code === 'forbidden', key);
			}
		}).pipe(Effect.provide(workspace({ seed, now: NOW })))
	);
});

describe('a kiosk', () => {
	const ROSTERED = idOf('roster_entry', uuid(100));
	it.live('writes no roster entry itself, whatever the company: a new day or a clock on one', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			const kiosk = yield* t.as(t.member(['kiosk']));
			const actual_worked_intervals = [{ start: Instant.make('2026-08-20T00:00:00.000Z') }];
			// the pack's own company is an ordinary one and the stint is in force today: the kiosk reads neither a stint
			// nor a roster day, so it can name none
			const made = yield* refusal(
				kiosk.act({
					'roster_entry.create': [
						{
							employment_id: STINT,
							work_date: PlainDate.make('2026-08-20'),
							shift_definition_id: idOf('shift_definition', WORK),
							actual_worked_intervals
						}
					]
				})
			);
			assert.equal(made.code, 'not_found');
			const clocked = yield* refusal(
				kiosk.act({
					'roster_entry.update': [
						{
							target: yield* current(t, 'roster_entry', ROSTERED),
							set: { actual_worked_intervals }
						}
					]
				})
			);
			assert.equal(clocked.code, 'not_found');
			// and its policy holds no write on any model: a punch is the call's, under the call's own policy
			assert.deepEqual(
				Object.values(t.manifest.policies['kiosk']?.grants ?? {}).flatMap((grant) =>
					Object.keys(grant).filter((held) => held !== 'outputs')
				),
				[]
			);
		}).pipe(
			Effect.provide(
				workspace({
					seed: {
						...base,
						roster_entry: [
							{ id: ROSTERED, employment_id: EMPLOYMENT, work_date: '2026-08-19', findings: [] }
						]
					},
					now: NOW
				})
			)
		)
	);
});

describe('a loan', () => {
	const loan = {
		entity_id: ENTITY,
		employment_id: STINT,
		catalog_code: 'LOAN_RECOVERY_FESTIVE_ADVANCE',
		quantity: '1000',
		repayment_period: { from: PlainDate.make('2026-09-01'), to: PlainDate.make('2026-11-30') }
	};

	it.live('is made by HR controllers and the HR manager, and by no other role', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			// the worker's own login, under each role: only roster roles and L1 can reference the stint, and none may lend on it
			for (const policies of [
				['senior_management'],
				['employee', 'manager'],
				['employee', 'supervisor'],
				['employee', 'team_leader'],
				['employee']
			])
				assert.equal(
					(yield* refusal(
						(yield* t.as(t.member(policies, { id: uuid(3) }))).act({
							'loan_catalog_entry.create': [loan]
						})
					)).code,
					policies.some((role) => ['manager', 'supervisor', 'team_leader'].includes(role))
						? 'forbidden'
						: 'not_found',
					policies.join(', ')
				);
			for (const policies of [['hr_controller'], ['hr_manager']]) {
				const made = yield* (yield* t.as(t.member(policies))).act({
					'loan_catalog_entry.create': [loan]
				});
				assert.equal(made.kind, 'committed', policies.join(', '));
			}
		}).pipe(Effect.provide(workspace({ seed: base, now: NOW })))
	);
});
