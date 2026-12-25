// A staff account, including one joining by invitation, signs in through the fixture teams.
// A person outside HR sees only their own profile, and never the HR Controller app.
import assert from 'node:assert/strict';
import { describe, it } from '@effect/vitest';
import { TestWorkspace, type Caller } from '@norbital-ai/fuselage-cli/test';
import { Effect, Schema } from 'effect';
import { isJsonObject, type Json } from '../../src/lib/foundation.ts';
import type { JsonObject } from '../../src/lib/contracts.ts';
import { idOf } from '../../src/lib/reads.ts';
import { PlainDate } from '@norbital-ai/fuselage';
import { stationFacesRead, stationPeopleSearchRead } from '../../src/app/attendance/punch.ts';
import { pay } from '../pay_kit.ts';
import {
	RESIGNED,
	EMPLOYMENT,
	ENTITY,
	PAY_GROUP,
	agreedTerms,
	asking,
	endStint,
	leaveCreate,
	lawWith,
	pack,
	packTerms,
	ruleFixture,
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
// each on a fixture team, with a stint and a contract, so the closed month gives everyone a payslip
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
				true_as_of: '2025-01-01',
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
/** How many rows an answer holds. */
const rowsIn = (answer: unknown) => {
	const page: Json = JSON.parse(JSON.stringify(answer));
	const rows = isJsonObject(page) ? page['rows'] : undefined;
	return Array.isArray(rows) ? rows.length : 0;
};

describe('people outside HR', () => {
	it.live(
		'signed in through a fixture team, or as a newcomer, read only their own profile, and never open the HR Controller app',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				yield* pay(t, '2026-08');
				const everyone = yield* Effect.all(
					{
						employee_profile: t.stored_query.employee_profile({ name: 'row', limit: 100 }),
						payslip: t.stored_query.payslip({ name: 'row', limit: 100 })
					},
					{ concurrency: 'unbounded' }
				);
				// the month paid everyone, so another person's payslip is there to be seen
				assert.equal(everyone.payslip.rows.length, people.length + 1);

				const signIn = (email: string) =>
					Effect.gen(function* () {
						const authority = yield* t.sign_in(email);
						yield* t.run_due();
						return { authority, caller: yield* t.as(authority) };
					});
				const asks = (caller: Effect.Success<ReturnType<typeof signIn>>['caller']) => ({
					profiles: caller.query.employee_profile({ name: 'row', limit: 100 }),
					terms: caller.query.contract_terms({ name: 'row', limit: 100 }),
					slips: caller.query.payslip({ name: 'row', limit: 100 }),
					runs: caller.query.payroll_run({ name: 'paid', limit: 10 })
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
					const seen = { profiles: yield* asks(caller).profiles };
					assert.ok(yield* Effect.flip(asks(caller).terms));
					assert.ok(yield* Effect.flip(asks(caller).slips));
					assert.ok(yield* Effect.flip(asks(caller).runs));
					if (one.label === 'Employee')
						assert.deepEqual(authority.capabilities.apps, ['hr_employee']);
					assert.deepEqual(
						seen.profiles.rows.map((row) => row.id),
						[one.profile],
						`${one.label} reads only their own profile`
					);
					assert.ok(yield* Effect.flip(caller.query.obligation({ name: 'row', limit: 1 })));
					const nested = yield* caller.query.employee_profile({ name: 'default', limit: 10 });
					assert.ok(!JSON.stringify(nested).includes(one.employment));
				}
				// invited to Employee: their own new profile, no one else's, and no payslip of anyone's
				const newcomer = yield* signIn('newcomer@example.test');
				const joined = newcomer.authority.actor;
				assert.ok(joined.kind === 'member');
				const own = yield* t.stored_query.employee_profile({
					name: 'row',
					where: { user_id: { eq: idOf('sys_user', joined.id) } },
					limit: 2
				});
				assert.equal(own.rows.length, 1);
				assert.ok(!newcomer.authority.capabilities.apps.includes('hr_controller'));
				const fresh = { profiles: yield* asks(newcomer.caller).profiles };
				assert.deepEqual(
					fresh.profiles.rows.map((row) => row.id),
					own.rows.map((row) => row.id)
				);
				assert.ok(yield* Effect.flip(asks(newcomer.caller).runs));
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
				assert.equal(hrSees.profiles.rows.length, everyone.employee_profile.rows.length);
			}).pipe(Effect.provide(workspace({ seed, now: NOW })))
	);

	it.live('read nothing of another company: every model and query, swept', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			yield* pay(t, '2026-08');
			yield* pay(t, '2026-08', theirs(PAY_GROUP), theirs(ENTITY));
			const sweep = (email: string) =>
				Effect.gen(function* () {
					const authority = yield* t.sign_in(email);
					yield* t.run_due();
					const caller = yield* t.as(authority);
					const read = new Map<string, number>();
					const theirsSeen: Array<string> = [];
					for (const [model, { queries }] of Object.entries(t.manifest.exposures))
						for (const name of Object.keys(queries ?? {})) {
							const asked = yield* Effect.result(asking(caller, model, { name, limit: 1000 }));
							// a query nobody granted is refused, or is no more than one that is
							if (asked._tag === 'Failure') {
								assert.equal(authority.models[model]?.read[name], undefined, `${model}.${name}`);
								continue;
							}
							read.set(`${model}.${name}`, rowsIn(asked.success));
							const text = JSON.stringify(asked.success);
							if ([...theirIds.values()].some((id) => text.includes(id)))
								theirsSeen.push(`${model}.${name}`);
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
						const signed = yield* t.sign_in(email);
						assert.ok(signed.actor.kind === 'member');
						const asker = yield* t.as(
							t.member(['employee', 'requester'], { id: signed.actor.id, teams: ['employee'] })
						);
						const asked = yield* asker.create.leave_catalog_entry([
							leaveCreate({
								employment_id: idOf('employment', employment),
								catalog_code: 'NPL',
								days: wholeDays(day)
							})
						]);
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
				assert.ok(
					!JSON.stringify(
						yield* manager.query.leave_catalog_entry({ name: 'kiosk', limit: 100 })
					).includes(theirs(EMPLOYMENT)),
					"the Production Manager reads none of the other company's leave"
				);
				yield* manager.approvals.decide(ours, { decision: 'approve' });
				// once their stint there has ended, they decide that company's requests no more
				yield* endStint(t, '2026-08-10', 'Resigned', people[1]?.employment);
				const former = yield* Effect.all(
					{
						entity: manager.query.entity({ name: 'self_service', limit: 10 }),
						employment: manager.query.employment({ name: 'schedule', limit: 100 })
					},
					{ concurrency: 'unbounded' }
				);
				assert.ok(former.entity.rows.every((row) => row.id !== ENTITY));
				assert.ok(former.employment.rows.every((row) => row.entity_id !== ENTITY));
				const after = yield* ask('worker@example.test', ENTITY, EMPLOYMENT, '2026-08-21');
				assert.ok(
					(yield* Effect.flip(manager.approvals.decide(after, { decision: 'approve' }))) !==
						undefined
				);
			}).pipe(Effect.provide(workspace({ seed: twoCompanies, now: NOW })))
	);

	// L1 reads every company without operational authority.
	const l1 = person(PEOPLE.length, 'L1 Manager', 'manager');
	const twoRows: Readonly<Record<string, readonly JsonObject[]>> = twoCompanies;
	it.live('moves the board at local midnight for an already signed-in production manager', () => {
		const manager = people[1];
		assert.ok(manager);
		const seed = {
			...twoCompanies,
			employment: [
				...(twoRows.employment ?? []).map((row) =>
					row.id === manager.employment
						? {
								...row,
								effective_range: { from: '2025-01-01', to: '2026-08-15' },
								ending: { kind: 'transfer', to: uuid(8900) }
							}
						: row
				),
				{
					...manager.rows.employment,
					id: uuid(8900),
					entity_id: theirs(ENTITY),
					effective_range: { from: '2026-08-16', to: '2026-08-20' },
					ending: RESIGNED
				}
			],
			contract_terms: [
				...(twoRows.contract_terms ?? []),
				{
					...manager.rows.contract_terms,
					id: uuid(8901),
					employment_id: uuid(8900),
					pay_group_id: theirs(PAY_GROUP),
					effective_from: '2026-08-16'
				}
			],
			statutory_parameters: [
				...(twoRows.statutory_parameters ?? []),
				{
					...manager.rows.statutory_parameters,
					id: uuid(8902),
					employment_id: uuid(8900),
					effective_from: '2026-08-16'
				}
			]
		};
		return Effect.gen(function* () {
			const t = yield* TestWorkspace;
			const caller = yield* t.as(yield* t.sign_in(manager.email));
			for (const [at, company] of [
				['2026-08-15T15:59:59.999Z', ENTITY],
				['2026-08-15T16:00:00.000Z', theirs(ENTITY)],
				['2026-08-20T15:59:59.999Z', theirs(ENTITY)],
				['2026-08-20T16:00:00.000Z', null]
			] as const) {
				t.clock.set(at);
				const seen = yield* Effect.all(
					{
						entity: caller.query.entity({ name: 'self_service', limit: 10 }),
						employment: caller.query.employment({ name: 'schedule', limit: 100 }),
						roster_entry: caller.query.roster_entry({ name: 'schedule', limit: 100 })
					},
					{ concurrency: 'unbounded' }
				);
				assert.deepEqual(
					seen.entity.rows.map((r) => r.id),
					company === null ? [] : [company],
					at
				);
				assert.deepEqual(
					[...new Set(seen.employment.rows.map((r) => r.entity_id))],
					company === null ? [] : [company],
					at
				);
				assert.deepEqual(
					seen.roster_entry.rows.map((r) => r.employment_id?.id),
					company === null ? [] : [company === ENTITY ? EMPLOYMENT : theirs(EMPLOYMENT)],
					at
				);
			}
		}).pipe(Effect.provide(workspace({ seed, now: NOW })));
	});

	const withL1 = {
		...twoCompanies,
		...Object.fromEntries(
			Object.entries(l1.rows).map(([model, row]) => [model, [...(twoRows[model] ?? []), row]])
		)
	};
	it.live(
		'isolates confidential obligations, profiles, contracts, rosters and payroll including nested slips',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				yield* pay(t, '2026-08');
				yield* pay(t, '2026-08', theirs(PAY_GROUP), theirs(ENTITY));
				const read = ({ query }: Caller) =>
					Effect.all(
						{
							employee_profile: query.employee_profile({ name: 'row', limit: 100 }),
							employment: query.employment({ name: 'row', limit: 100 }),
							contract_terms: query.contract_terms({ name: 'row', limit: 100 }),
							roster_entry: query.roster_entry({ name: 'row', limit: 100 }),
							obligation: query.obligation({ name: 'row', limit: 100 }),
							payroll_run: query.payroll_run({ name: 'default', limit: 100 }),
							payslip: query.payslip({ name: 'row', limit: 100 })
						},
						{ concurrency: 'unbounded' }
					);
				const hr = yield* t.as(t.member(['hr_manager'], { id: uuid(98) }));
				const full = yield* read(hr);
				const markers = [
					'restricted-example',
					'protected-case',
					theirs(ENTITY),
					theirs(EMPLOYMENT),
					theirs(uuid(4)),
					'900909-09-0909'
				];
				const l1View = yield* read(yield* t.as(yield* t.sign_in(l1.email)));
				for (const marker of markers) {
					assert.ok(JSON.stringify(full).includes(marker), marker);
					assert.ok(JSON.stringify(l1View).includes(marker), marker);
				}
				assert.ok(full.roster_entry.rows.some((r) => r.employment_id === theirs(EMPLOYMENT)));
				for (const caller of [
					yield* t.as(yield* t.sign_in('hr.controller@example.test')),

					yield* t.as(t.member(['entity_hr_controller'], { id: uuid(97) }))
				]) {
					const visible = yield* read(caller);
					for (const marker of markers)
						assert.ok(!JSON.stringify(visible).includes(marker), marker);
				}
			}).pipe(
				Effect.provide(
					workspace({
						now: NOW,
						seed: {
							...withL1,
							entity: (twoRows.entity ?? []).map((row) =>
								row.id === theirs(ENTITY) ? { ...row, confidential: true } : row
							),
							obligation: [
								{
									id: uuid(994),
									entity_id: theirs(ENTITY),
									occurrence_key: 'restricted-example',
									title: 'restricted-example',
									cases: [
										{
											occurrence_key: 'protected-case',
											title: 'protected-case',
											employee_id: theirs(uuid(4)),
											employment_id: theirs(EMPLOYMENT)
										}
									]
								}
							]
						}
					})
				)
			)
	);
	it.live(
		'raises one task per duty and run when every payslip triggers two independent checks',
		() => {
			const review = (name: string) => ({
				name,
				description: 'Review the affected payslips.',
				source_collection: 'payslip',
				events: ['create'],
				target_collection: 'obligation',
				target_action: 'create',
				reads: {},
				lookup: { title: name },
				effects:
					"return [{entity_id:ctx.entry.entity_id,employee_id:ctx.entry.employee_id,employment_id:ctx.entry.employment_id,title:ctx.lookup.title,due_on:'2026-09-09',occurrence_key:ctx.lookup.title+':'+ctx.entry.id}];"
			});
			return Effect.gen(function* () {
				const t = yield* TestWorkspace;
				const run = yield* pay(t, '2026-08');
				const { obligation, payslip } = yield* Effect.all(
					{
						obligation: t.stored_query.obligation({ name: 'row', limit: 100 }),
						payslip: t.stored_query.payslip({ name: 'row', limit: 100 })
					},
					{ concurrency: 'unbounded' }
				);
				assert.ok(payslip.rows.length > 1);
				for (const name of ['WAGE', 'DEDUCTION']) {
					const checks = obligation.rows.filter((row) => row.occurrence_key.includes(name));
					assert.equal(checks.length, 1);
					const task = checks[0];
					assert.ok(task);
					assert.ok(task.occurrence_key.endsWith(':RUN:' + run.id));
					assert.deepEqual(
						task.cases?.map((c) => c.employee_id).sort(),
						payslip.rows.map((s) => s.employee_id).sort()
					);
					assert.equal(task.employee_id, null);
					assert.equal(task.due_on, '2026-09-09');
				}
			}).pipe(
				Effect.provide(
					workspace({
						now: NOW,
						seed: lawWith(seedRows, {
							registered_effect: { WAGE: review('WAGE'), DEDUCTION: review('DEDUCTION') }
						})
					})
				)
			);
		}
	);
	it.live('an L1 manager can read pay across companies and cannot change payroll', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			yield* pay(t, '2026-08');
			yield* pay(t, '2026-08', theirs(PAY_GROUP), theirs(ENTITY));
			const manager = yield* t.as(yield* t.sign_in(l1.email));
			const seen = yield* Effect.all(
				{
					employee_profile: manager.query.employee_profile({ name: 'row', limit: 100 }),
					employment: manager.query.employment({ name: 'row', limit: 100 }),
					contract_terms: manager.query.contract_terms({ name: 'row', limit: 100 }),
					payslip: manager.query.payslip({ name: 'row', limit: 100 })
				},
				{ concurrency: 'unbounded' }
			);
			assert.ok(seen.employee_profile.rows.some((row) => row.id === uuid(4)));
			assert.ok(seen.payslip.rows.length > 0, "reads its own company's payslips");
			assert.ok(seen.payslip.rows.some((row) => row.employee_id === theirs(uuid(4))));
			assert.ok(
				yield* Effect.flip(manager.create.payroll_run([{ entity_id: ENTITY, period: '2026-09' }]))
			);
		}).pipe(Effect.provide(workspace({ seed: withL1, now: NOW })))
	);

	it.live("a company's kiosk loads only the faces of people who work there", () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			const kiosk = yield* t.as(t.member(['kiosk']));
			const faces = yield* kiosk.query.employee_profile(stationFacesRead(ENTITY));
			assert.deepEqual(
				faces.rows.map((row) => row.id),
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
				const found = yield* kiosk.query.employee_profile(
					stationPeopleSearchRead(ENTITY, 'Worker')
				);
				assert.deepEqual(
					found.rows.map((row) => row.id),
					[uuid(4)]
				);
				// Even without a search term, the kiosk policy never exposes profiles with no employment
				const allVisible = yield* kiosk.query.employee_profile({ name: 'kiosk', limit: 100 });
				assert.ok(
					allVisible.rows.every((row) => row.id !== uuid(9901)),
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
									true_as_of: '2025-01-01',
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
		'roster approvals name whose person-day or import it is, and the default query exposes employee names for held rows',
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
				const single = yield* teamLeader.create.roster_entry([
					{
						employment_id: idOf('employment', EMPLOYMENT),
						work_date: PlainDate.unsafe('2026-08-20'),
						shift_definition_id: idOf('shift_definition', WORK)
					}
				]);
				assert.equal(single.kind, 'pending_approval');
				const singleMeta = yield* approvalMeta(single.request_id);
				assert.equal(singleMeta?.label, 'Worker · W1 · 2026-08-20');

				// 2. Bulk roster import for two people: approval summary names them
				const otherEmp = people[0]?.employment;
				assert.ok(otherEmp !== undefined);
				const bulk = yield* teamLeader.import.roster_entry({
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
				});
				assert.equal(bulk.kind, 'pending_approval');
				const bulkMeta = yield* approvalMeta(bulk.request_id);
				assert.equal(bulkMeta?.summary, 'Team Leader, Worker');

				// 3. The default query of roster_entry includes nested employee_id.name so HR approval tables show employee names
				const singleRecord = single.records[0];
				assert.ok(singleRecord !== undefined);
				const held = yield* hr.query.roster_entry({
					name: 'default',
					where: { id: { eq: idOf('roster_entry', singleRecord.id) } }
				});
				assert.deepEqual(
					held.rows.map((row) => [row.work_date, row.employment_id?.employee_id?.name]),
					[['2026-08-20', 'Worker']]
				);
			}).pipe(Effect.provide(workspace({ seed, now: NOW })))
	);
});

it.live(
	'keeps the annual self-service link usable for controllers whose own employer is outside their HR scope',
	() =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			yield* pay(t, '2026-08');
			const paid = yield* t.stored_query.payslip({ name: 'row', limit: 10 });
			assert.equal(paid.rows.length, people.length + 1);
			for (const [address, id] of [
				['worker@example.test', uuid(4)],
				['hr.controller@example.test', uuid(2031)]
			] as const) {
				const auth = yield* t.sign_in(address);
				const caller = yield* t.as(auth);
				assert.ok(auth.capabilities.apps.includes('hr_controller'));
				assert.ok(auth.capabilities.apps.includes('hr_employee'));
				const got = yield* Effect.all(
					{
						employee_profile: caller.query.employee_profile({
							name: 'default',
							limit: 20
						}),
						payslip: caller.query.payslip({ name: 'row', limit: 10 }),
						obligation: caller.query.obligation({ name: 'row', limit: 10 }),
						contract_terms: caller.query.contract_terms({ name: 'row', limit: 10 })
					},
					{ concurrency: 'unbounded' }
				);
				assert.deepEqual(
					got.employee_profile.rows.map((r) => r.id),
					[id]
				);
				assert.deepEqual(got.employee_profile.rows[0]?.employment, []);
				assert.equal(got.contract_terms.rows.length, 0);
				assert.equal(got.payslip.rows.length, 0);
				assert.equal(got.obligation.rows.length, 0);
				const [own] = got.employee_profile.rows;
				assert.ok(own);
				const updated = yield* caller.update.employee_profile([
					{
						target: own,
						set: { particulars_confirmed_on: PlainDate.make('2026-08-12') }
					}
				]);
				assert.equal(updated.kind, 'committed');
				const [fresh] = (yield* t.stored_query.employee_profile({
					name: 'row',
					where: { id: { eq: own.id } },
					limit: 1
				})).rows;
				assert.ok(fresh);
				assert.equal(fresh.particulars_confirmed_on, '2026-08-12');
				assert.ok(
					yield* Effect.flip(
						caller.update.employee_profile([
							{ target: fresh, set: { true_as_of: PlainDate.make('2020-01-01') } }
						])
					)
				);
			}
		}).pipe(
			Effect.provide(
				workspace({
					now: '2026-08-12T01:00:00.000Z',
					seed: {
						...seed,
						entity: (seedRows['entity'] ?? []).map((r) => ({
							...r,
							confidential: true
						})),
						sys_user: seed.sys_user.map((r) =>
							r['id'] === uuid(3) ? { ...r, team: 'entity_hr_controller' } : r
						)
					}
				})
			)
		)
);
