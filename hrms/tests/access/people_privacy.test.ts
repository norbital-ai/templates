// A staff account, including one joining by invitation, signs in through the fixture teams.
// A person outside HR sees only their own profile, contract
// and payslips, and never the HR Controller app.
import assert from 'node:assert/strict';
import { describe, it } from '@effect/vitest';
import { TestWorkspace } from '@norbital-ai/fuselage-cli/test';
import { Effect, Schema } from 'effect';
import { isJsonObject, type Json } from '../../src/lib/foundation.ts';
import type { JsonObject } from '../../src/lib/contracts.ts';
import { idOf } from '../../src/lib/reads.ts';
import { PlainDate } from '@norbital-ai/fuselage';
import { stationFacesRead, stationPeopleSearchRead } from '../../src/app/attendance/punch.ts';
import { pay } from '../amendment_kit.ts';
import {
	EMPLOYMENT,
	ENTITY,
	PAY_GROUP,
	agreedTerms,
	endStint,
	leaveCreate,
	pack,
	packTerms,
	query,
	ruleFixture,
	storedQuery,
	uuid,
	WORK,
	wholeDays,
	workspace
} from '../kit.ts';

const NOW = '2026-08-15T02:00:00.000Z';
const base = pack(
	'ZZ',
	'Asia/Kuala_Lumpur',
	packTerms(3000, 'MANUAL_LABOUR'),
	{},
	[{ date: '2026-08-03', shift: WORK, hours: 8 }],
	[{ date: '2026-08-31', kind: 'PUBLIC_HOLIDAY' }]
);
// each on a fixture team, with a stint and a contract, so the paid month gives everyone a payslip
const PEOPLE = [
	['Team Leader', 'team_leader'],
	['Production Manager', 'production_manager'],
	['Supervisor', 'supervisor'],
	['HR Controller', 'hr_controller']
] as const;
const person = (index: number, name: string, team: string) => {
	const n = 2000 + index * 10,
		email = `${name.toLowerCase().replaceAll(' ', '.')}@example.test`;
	return {
		email,
		profile: idOf('employee_profile', uuid(n + 1)),
		employment: idOf('employment', uuid(n + 2)),
		rows: {
			sys_user: { id: uuid(n), name, email, kind: 'staff', team },
			employee_profile: {
				id: uuid(n + 1),
				user_id: uuid(n),
				name,
				date_of_birth: '1985-05-05',
				gender: 'FEMALE',
				identity_number: `850505-05-${n}`,
				bank: {
					bank_name: 'Bank',
					bank_code: '001',
					bank_account_number: String(n),
					bank_account_name: name
				}
			},
			employee_balance: { id: uuid(n + 3), employee_id: uuid(n + 1), account: {} },
			employment: {
				id: uuid(n + 2),
				employee_id: uuid(n + 1),
				entity_id: ENTITY,
				employee_number: `P${index + 1}`,
				effective_range: { from: '2025-01-01', to: null },
				service_started_on: '2025-01-01'
			},
			contract_terms: {
				id: uuid(n + 4),
				employment_id: uuid(n + 2),
				effective_from: '2025-01-01',
				engagement: 'EMPLOYEE',
				pay_group_id: PAY_GROUP,
				...agreedTerms(5000, 'NON_MANUAL')
			},
			statutory_parameters: {
				id: uuid(n + 5),
				employment_id: uuid(n + 2),
				effective_from: '2025-01-01',
				parameters: { marital_status: 'SINGLE', residency_status: 'CITIZEN' }
			}
		}
	};
};
const people = PEOPLE.map(([name, team], index) => person(index, name, team));
const rowsOf = (model: keyof (typeof people)[number]['rows']) => [
	...(base[model] ?? []),
	...people.map((one) => one.rows[model])
];
const seed = {
	...base,
	sys_user: rowsOf('sys_user'),
	employee_profile: rowsOf('employee_profile'),
	employee_balance: rowsOf('employee_balance'),
	employment: rowsOf('employment'),
	contract_terms: rowsOf('contract_terms'),
	statutory_parameters: rowsOf('statutory_parameters'),
	// a newcomer invited to Employee, and one an administrator has not placed in a team yet
	sys_invitation: [
		{
			id: uuid(2900),
			email: 'newcomer@example.test',
			team: 'employee',
			expires_at: '2026-09-01T00:00:00.000Z'
		},
		{ id: uuid(2901), email: 'unplaced@example.test', expires_at: '2026-09-01T00:00:00.000Z' }
	]
};

// another company like the first, its every row under an id of its own
const LAW = new Set(Object.keys(ruleFixture('ZZ')));
const theirIds = new Map(
	Object.entries(base)
		.filter(([model]) => !LAW.has(model))
		.flatMap(([, rows]) => rows.map((row) => String(row['id'])))
		.map((id, index) => [id, uuid(5000 + index)] as const)
);
const theirs = (id: string) => theirIds.get(id) ?? id;
const moved = (value: Json): Json =>
	typeof value === 'string'
		? theirs(value)
		: Array.isArray(value)
			? value.map(moved)
			: isJsonObject(value)
				? Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, moved(inner)]))
				: value;
const OTHER: Readonly<Record<string, JsonObject>> = {
	entity: { code: 'E2', name: 'Other Company' },
	sys_user: { name: 'Other Worker', email: 'other.worker@example.test' },
	employee_profile: { name: 'Other Worker', identity_number: '900909-09-0909' },
	employment: { employee_number: 'OW1' }
};
const seedRows: Readonly<Record<string, readonly JsonObject[]>> = seed;
const twoCompanies = {
	...seed,
	...Object.fromEntries(
		Object.entries(base)
			.filter(([model]) => !LAW.has(model))
			.map(([model, rows]) => [
				model,
				[
					...(seedRows[model] ?? []),
					...rows.map((row): JsonObject => {
						const swapped = moved(row);
						return { ...(isJsonObject(swapped) ? swapped : {}), ...OTHER[model] };
					})
				]
			])
	)
};
/** How many rows an answer holds for its one root. */
const rowsIn = (answer: unknown, model: string) => {
	const tree: Json = JSON.parse(JSON.stringify(answer));
	const root = isJsonObject(tree) ? tree[model] : undefined;
	const rows = isJsonObject(root) ? root['rows'] : undefined;
	return Array.isArray(rows) ? rows.length : 0;
};

describe('people outside HR', () => {
	it.live(
		'signed in through a fixture team, or as a newcomer, read only their own profile, contract and payslips, and never open the HR Controller app',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				yield* pay(t, '2026-08');
				const everyone = yield* storedQuery(t, {
					employee_profile: { fields: ['user_id'], limit: 100 },
					payslip: { fields: ['employee_id'], limit: 100 }
				});
				// the month paid everyone, so another person's payslip is there to be seen
				assert.equal(everyone.payslip.rows.length, people.length + 1);

				const signIn = (email: string) =>
					Effect.gen(function* () {
						const authority = yield* t.sign_in(email);
						assert.deepEqual((yield* t.run_due()).failed, []);
						return { authority, caller: yield* t.as(authority) };
					});
				const asks = (caller: Effect.Success<ReturnType<typeof signIn>>['caller']) => ({
					profiles: query(t, caller, {
						employee_profile: { fields: ['name', 'identity_number', 'bank'], limit: 100 }
					}),
					terms: query(t, caller, {
						contract_terms: { fields: ['employment_id', 'rate'], limit: 100 }
					}),
					slips: query(t, caller, { payslip: { fields: ['employee_id', 'net_pay'], limit: 100 } }),
					runs: query(t, caller, {
						payroll_run: {
							fields: ['period'],
							payslips: { fields: ['employee_id'], limit: 100 },
							limit: 10
						}
					})
				});
				const reads = (caller: Effect.Success<ReturnType<typeof signIn>>['caller']) =>
					Effect.all(asks(caller));

				const placed = [
					{
						label: 'Employee',
						email: 'worker@example.test',
						profile: uuid(4),
						employment: EMPLOYMENT
					},
					...people
						.filter((one) => one.rows.sys_user.team !== 'hr_controller')
						.map((one) => ({ label: one.rows.sys_user.team, ...one }))
				];
				for (const one of placed) {
					const { authority, caller } = yield* signIn(one.email);
					assert.ok(
						!authority.capabilities.apps.includes('hr_controller'),
						`${one.label} must not open the HR Controller app`
					);
					const seen = yield* reads(caller);
					assert.deepEqual(
						seen.profiles.employee_profile.rows.map((row) => row.id),
						[one.profile],
						`${one.label} reads only their own profile`
					);
					assert.deepEqual(
						seen.terms.contract_terms.rows.map((row) => row.employment_id),
						[one.employment],
						`${one.label} reads only their own contract`
					);
					assert.deepEqual(
						seen.slips.payslip.rows.map((row) => row.employee_id),
						[one.profile],
						`${one.label} reads only their own payslip`
					);
					assert.deepEqual(
						seen.runs.payroll_run.rows.flatMap((row) =>
							(row.payslips ?? []).map((slip) => slip.employee_id)
						),
						[one.profile],
						`${one.label} reads only their own payslip inside the run`
					);
				}

				// invited to Employee: their own new profile, no one else's, and no payslip of anyone's
				const newcomer = yield* signIn('newcomer@example.test');
				const joined = newcomer.authority.actor;
				assert.ok(joined.kind === 'member');
				const own = yield* storedQuery(t, {
					employee_profile: {
						where: { user_id: { eq: idOf('sys_user', joined.id) } },
						fields: ['id'],
						limit: 2
					}
				});
				assert.equal(own.employee_profile.rows.length, 1);
				assert.ok(!newcomer.authority.capabilities.apps.includes('hr_controller'));
				const fresh = yield* reads(newcomer.caller);
				assert.deepEqual(
					fresh.profiles.employee_profile.rows.map((row) => row.id),
					own.employee_profile.rows.map((row) => row.id)
				);
				assert.deepEqual(fresh.terms.contract_terms.rows, []);
				assert.deepEqual(fresh.slips.payslip.rows, []);
				assert.deepEqual(fresh.runs.payroll_run.rows, []);

				// in no team yet: no app, and every people read is refused
				const unplaced = yield* signIn('unplaced@example.test');
				assert.deepEqual(unplaced.authority.capabilities.apps, []);
				const refused = yield* Effect.all(asks(unplaced.caller), { mode: 'result' });
				for (const [read, answer] of Object.entries(refused))
					assert.ok(answer._tag === 'Failure', `a member in no team is refused ${read}`);

				// the check tells: HR opens the app and reads everyone it controls
				const hr = yield* signIn('hr.controller@example.test');
				assert.ok(hr.authority.capabilities.apps.includes('hr_controller'));
				const hrSees = yield* reads(hr.caller);
				assert.equal(
					hrSees.profiles.employee_profile.rows.length,
					everyone.employee_profile.rows.length
				);
			}).pipe(Effect.provide(workspace({ seed, now: NOW })))
	);

	it.live('read nothing of another company: every model and output their teams grant, swept', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			yield* pay(t, '2026-08');
			yield* pay(t, '2026-08', theirs(PAY_GROUP), theirs(ENTITY));
			const sweep = (email: string) =>
				Effect.gen(function* () {
					const authority = yield* t.sign_in(email);
					assert.deepEqual((yield* t.run_due()).failed, []);
					const caller = yield* t.as(authority);
					const read = new Map<string, number>();
					const theirsSeen: Array<string> = [];
					for (const [model, access] of Object.entries(authority.models))
						for (const output of Object.keys(access.read)) {
							const request: Parameters<typeof caller.query>[0] = JSON.parse(
								JSON.stringify({ [model]: { output, limit: 1000 } })
							);
							const answer = yield* caller.query(request);
							read.set(`${model}.${output}`, rowsIn(answer, model));
							const text = JSON.stringify(answer);
							if ([...theirIds.values()].some((id) => text.includes(id)))
								theirsSeen.push(`${model}.${output}`);
						}
					return { read, theirsSeen };
				});
			for (const [email, schedules] of [
				['worker@example.test', false],
				['newcomer@example.test', false],
				['team.leader@example.test', true],
				['production.manager@example.test', true],
				['supervisor@example.test', true]
			] as const) {
				const { read, theirsSeen } = yield* sweep(email);
				// the member directory (id and name) is Fuselage's own: staff read staff, whichever company
				assert.deepEqual(
					theirsSeen,
					['sys_user.directory'],
					`${email} reads nothing of the other company`
				);
				// and the board they plan on is their own company's, not an empty one
				if (schedules)
					assert.ok((read.get('roster_entry.schedule') ?? 0) > 0, `${email} reads its own board`);
			}
			// the sweep tells: HR reads the other company too
			const hr = yield* sweep('hr.controller@example.test');
			assert.ok(hr.theirsSeen.includes('roster_entry.default'));
			assert.ok(hr.theirsSeen.includes('payslip.default'));
		}).pipe(Effect.provide(workspace({ seed: twoCompanies, now: NOW })))
	);

	it.live(
		"ask their own company's manager to approve leave; another company's request is never theirs to decide or read",
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				const manager = yield* t.as(yield* t.sign_in('production.manager@example.test'));
				const ask = (email: string, entity: string, employment: string, day: string) =>
					Effect.gen(function* () {
						const asker = yield* t.as(yield* t.sign_in(email));
						const asked = yield* asker.act({
							'leave_catalog_entry.create': [
								leaveCreate({
									entity_id: idOf('entity', entity),
									employment_id: idOf('employment', employment),
									catalog_code: 'NPL',
									days: wholeDays(day)
								})
							]
						});
						assert.ok(asked.kind === 'pending_approval');
						return asked.request_id;
					});
				const ours = yield* ask('worker@example.test', ENTITY, EMPLOYMENT, '2026-08-20');
				const other = yield* ask(
					'other.worker@example.test',
					theirs(ENTITY),
					theirs(EMPLOYMENT),
					'2026-08-20'
				);
				// the other company's request goes up to the group's managers, past the Production Manager
				const refused = yield* Effect.flip(
					manager.approvals.decide(other, { decision: 'approve' })
				);
				assert.ok(refused !== undefined);
				for (const output of ['default', 'kiosk'])
					assert.ok(
						!JSON.stringify(
							yield* manager.query(
								JSON.parse(JSON.stringify({ leave_catalog_entry: { output, limit: 100 } }))
							)
						).includes(theirs(EMPLOYMENT)),
						`the Production Manager reads none of the other company's leave (${output})`
					);
				yield* manager.approvals.decide(ours, { decision: 'approve' });
				// once their stint there has ended, they decide that company's requests no more
				yield* endStint(t, '2026-08-10', 'Resigned', people[1]?.employment);
				const after = yield* ask('worker@example.test', ENTITY, EMPLOYMENT, '2026-08-21');
				assert.ok(
					(yield* Effect.flip(manager.approvals.decide(after, { decision: 'approve' }))) !==
						undefined
				);
			}).pipe(Effect.provide(workspace({ seed: twoCompanies, now: NOW })))
	);

	// an L1 manager is their own company's: its people, pay and requests, and nothing of another company
	const l1 = person(PEOPLE.length, 'L1 Manager', 'manager');
	const twoRows: Readonly<Record<string, readonly JsonObject[]>> = twoCompanies;
	const withL1 = {
		...twoCompanies,
		...Object.fromEntries(
			Object.entries(l1.rows).map(([model, row]) => [model, [...(twoRows[model] ?? []), row]])
		)
	};
	it.live(
		"an L1 manager reads and decides for their own company alone; another company's people, pay and requests stay hidden",
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				yield* pay(t, '2026-08');
				yield* pay(t, '2026-08', theirs(PAY_GROUP), theirs(ENTITY));
				const manager = yield* t.as(yield* t.sign_in(l1.email));
				const seen = yield* query(t, manager, {
					employee_profile: { fields: ['name'], limit: 100 },
					employment: { fields: ['entity_id'], limit: 100 },
					contract_terms: { fields: ['employment_id'], limit: 100 },
					payslip: { fields: ['employee_id'], limit: 100 }
				});
				assert.ok(seen.employee_profile.rows.some((row) => row.id === uuid(4)));
				assert.ok(seen.payslip.rows.length > 0, "reads its own company's payslips");
				const text = JSON.stringify(seen);
				assert.ok(
					![...theirIds.values()].some((id) => text.includes(id)),
					'reads nothing of the other company'
				);
				const ask = (email: string, entity: string, employment: string) =>
					Effect.gen(function* () {
						const asked = yield* (yield* t.as(yield* t.sign_in(email))).act({
							'leave_catalog_entry.create': [
								leaveCreate({
									entity_id: idOf('entity', entity),
									employment_id: idOf('employment', employment),
									catalog_code: 'NPL',
									days: wholeDays('2026-08-20')
								})
							]
						});
						assert.ok(asked.kind === 'pending_approval');
						return asked.request_id;
					});
				// the supervisor's manager is the L1 team: its member in their company decides
				const supervisor = people[2];
				assert.ok(supervisor !== undefined);
				yield* manager.approvals.decide(
					yield* ask(supervisor.email, ENTITY, supervisor.employment),
					{ decision: 'approve' }
				);
				// the other company's request goes past them, up to senior management
				const other = yield* ask('other.worker@example.test', theirs(ENTITY), theirs(EMPLOYMENT));
				assert.ok(
					(yield* Effect.flip(manager.approvals.decide(other, { decision: 'approve' }))) !==
						undefined
				);
			}).pipe(Effect.provide(workspace({ seed: withL1, now: NOW })))
	);

	it.live("a company's kiosk loads only the faces of people who work there", () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			const kiosk = yield* t.as(t.member(['kiosk']));
			const faces = yield* query(t, kiosk, stationFacesRead(ENTITY));
			assert.deepEqual(
				faces.employee_profile.rows.map((row) => row.id),
				[uuid(4)]
			);
		}).pipe(
			Effect.provide(
				workspace({
					seed: {
						...twoCompanies,
						// both companies' workers are enrolled
						employee_profile: (twoCompanies.employee_profile ?? []).map((row) =>
							row['id'] === uuid(4) || row['id'] === theirs(uuid(4))
								? { ...row, face_enrollment_status: 'APPROVED' }
								: row
						)
					},
					now: NOW
				})
			)
		)
	);

	it.live(
		"a company's kiosk name search lists only people who work at that company, never other companies' staff or unattached profiles",
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				const kiosk = yield* t.as(t.member(['kiosk']));
				const found = yield* query(t, kiosk, stationPeopleSearchRead(ENTITY, 'Worker'));
				assert.deepEqual(
					found.employee_profile.rows.map((row) => row.id),
					[uuid(4)]
				);
				// Even without a search term, the kiosk policy never exposes profiles with no employment
				const allVisible = yield* query(t, kiosk, {
					employee_profile: { output: 'kiosk', fields: ['id', 'name'], limit: 100 }
				});
				assert.ok(
					allVisible.employee_profile.rows.every((row) => row.id !== uuid(9901)),
					'unattached profile must not be readable by kiosk'
				);
			}).pipe(
				Effect.provide(
					workspace({
						seed: {
							...twoCompanies,
							employee_profile: [
								...(twoCompanies.employee_profile ?? []),
								{
									id: uuid(9901),
									name: 'Unattached Worker',
									date_of_birth: '1992-01-01',
									gender: 'MALE',
									identity_number: '920101-01-9901',
									bank: {
										bank_name: 'Bank',
										bank_code: '001',
										bank_account_number: '9901',
										bank_account_name: 'Unattached Worker'
									}
								}
							]
						},
						now: NOW
					})
				)
			)
	);

	it.live(
		'roster approvals name whose person-day or import it is, and default output exposes employee names for held rows',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				const teamLeader = yield* t.as(yield* t.sign_in('team.leader@example.test'));
				const hr = yield* t.as(yield* t.sign_in('hr.controller@example.test'));
				const ApprovalLogMeta = Schema.Struct({
					label: Schema.NullOr(Schema.String),
					summary: Schema.NullOr(Schema.String)
				});
				const approvalMeta = (id: string) =>
					t.db
						.rows(ApprovalLogMeta, {
							text: `SELECT log->0->>'label' AS label, log->0->>'summary' AS summary FROM fus_approvals WHERE id = $1::uuid`,
							params: [id]
						})
						.pipe(Effect.map((rows) => rows[0]));

				// 1. Single roster create: approval label names the worker, employee number, and date
				const single = yield* teamLeader.act({
					'roster_entry.create': [
						{
							employment_id: idOf('employment', EMPLOYMENT),
							work_date: PlainDate.unsafe('2026-08-20'),
							shift_definition_id: idOf('shift_definition', WORK)
						}
					]
				});
				assert.equal(single.kind, 'pending_approval');
				const singleMeta = yield* approvalMeta(single.request_id);
				assert.equal(singleMeta?.label, 'Worker · W1 · 2026-08-20');

				// 2. Bulk roster import for two people: approval summary names them
				const otherEmp = people[0]?.employment;
				assert.ok(otherEmp !== undefined);
				const bulk = yield* teamLeader.act({
					'roster_entry.import': {
						rows: [
							{
								employment_id: idOf('employment', EMPLOYMENT),
								work_date: PlainDate.unsafe('2026-08-21'),
								shift_definition_id: idOf('shift_definition', WORK)
							},
							{
								employment_id: otherEmp,
								work_date: PlainDate.unsafe('2026-08-21'),
								shift_definition_id: idOf('shift_definition', WORK)
							}
						],
						on_conflict: 'update'
					}
				});
				assert.equal(bulk.kind, 'pending_approval');
				const bulkMeta = yield* approvalMeta(bulk.request_id);
				assert.equal(bulkMeta?.summary, 'Team Leader, Worker');

				// 3. Default output on roster_entry includes nested employee_id.name so HR approval tables show employee names
				const singleRecord = single.records[0];
				assert.ok(singleRecord !== undefined);
				const held = yield* hr
					.query({
						roster_entry: {
							where: { id: { eq: idOf('roster_entry', singleRecord.id) } },
							employment_id: { employee_id: {} }
						}
					})
					.pipe(
						Effect.flatMap(
							Schema.decodeUnknownEffect(
								Schema.Struct({
									roster_entry: Schema.Struct({
										rows: Schema.Array(
											Schema.Struct({
												work_date: Schema.String,
												employment_id: Schema.Struct({
													employee_id: Schema.Struct({ name: Schema.String })
												})
											})
										)
									})
								})
							)
						)
					);
				assert.deepEqual(held.roster_entry.rows, [
					{
						work_date: '2026-08-20',
						employment_id: { employee_id: { name: 'Worker' } }
					}
				]);
			}).pipe(Effect.provide(workspace({ seed, now: NOW })))
	);
});
