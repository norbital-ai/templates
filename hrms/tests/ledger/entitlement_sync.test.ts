// The service reaches everyone: on a schedule, by hand, and from the events that change what someone is owed.
import assert from 'node:assert/strict';
import { describe, it } from '@effect/vitest';
import { PlainDate } from '@norbital-ai/fuselage';
import { JobResult, TestWorkspace, type Kit } from '@norbital-ai/fuselage-cli/test';
import { Effect, Schema } from 'effect';
import {
	apply,
	leftIn,
	periodOn,
	type Accounts,
	type PeriodKey
} from '../../src/data/model/employee_profile/employee_balance/service/core.ts';
import type { JsonObject } from '../../src/lib/contracts.ts';
import { idOf, objectValue } from '../../src/lib/reads.ts';
import {
	RESIGNED,
	ENTITY,
	PAY_GROUP,
	accountsIn,
	lawAt,
	lawWith,
	ledgerRows as allLedgerRows,
	measureOf,
	pack,
	recordEvents,
	syncAll as compute,
	uuid,
	wholeDays,
	workspace,
	leaveCreate,
	storedQuery,
	decimalNumber,
	packTerms,
	agreedTerms,
	withParameters,
	dueFailing
} from '../kit.ts';

const NOW = '2026-11-06T02:00:00.000Z';
const EMPLOYMENT = idOf('employment', uuid(6));
const terms = packTerms(3120, 'MANUAL_LABOUR');
type Seed = ReturnType<typeof pack>;
/** The pack's stint, hired on `from`: its first rows are dated with it. */
const hiredOn = (seed: Seed, from: string): Seed => ({
	...seed,
	employment: (seed.employment ?? []).map((row) => ({
		...row,
		service_started_on: from,
		effective_range: { from, to: null }
	})),
	contract_terms: (seed.contract_terms ?? []).map((row) => ({ ...row, effective_from: from })),
	statutory_parameters: (seed.statutory_parameters ?? []).map((row) => ({
		...row,
		effective_from: from
	}))
});
const seedOf = (from: string, account: Accounts = {}): Seed => {
	const seed = hiredOn(pack('ZL', 'Asia/Kuala_Lumpur', terms, {}, [], []), from);
	return {
		...seed,
		employee_balance: (seed.employee_balance ?? []).map((row) => ({ ...row, account }))
	};
};
/** The fixture row's own lookup: what the law in force on the day grants is read from it, never typed here. */
const lookupOf = (code: string, on = '2026-11-06') =>
	objectValue(lawAt('ZL', on).rows.leave_catalog.find((row) => row.code === code)?.lookup);
/** The days the row's service bands give someone with this many completed months. */
const band = (code: string, months: number, on?: string) => {
	const days = Schema.decodeUnknownSync(
		Schema.Array(Schema.Struct({ service_months: Schema.Number, days: Schema.Number }))
	)(lookupOf(code, on).service_bands).findLast((item) => item.service_months <= months)?.days;
	assert.ok(days !== undefined);
	return days;
};
/** Completed months of the fixture's service on 1 January 2026, the day its windows opened: joined 2023-01-01. */
const SERVED = 36;
const entitled = (t: Kit, code: string, employee?: string) =>
	accountsIn(t, employee).pipe(
		Effect.map((accounts) => measureOf(accounts, 'leave', code, 'entitled'))
	);
const ledgerRows = (t: Kit) =>
	allLedgerRows(t).pipe(Effect.map((rows) => rows.filter((row) => row.account === 'leave')));
const take = (t: Kit, code: string, date: string, as = t.admin) =>
	t.as(as).pipe(
		Effect.andThen((caller) =>
			caller.act({
				'leave_catalog_entry.create': [
					leaveCreate({
						entity_id: ENTITY,
						employment_id: EMPLOYMENT,
						catalog_code: code,
						days: wholeDays(date)
					})
				]
			})
		)
	);

describe('run by hand', () => {
	it.live(
		'computes everyone from the catalog, and opens no account for a row with no limit',
		() => {
			const seed = seedOf('2023-01-01');
			return Effect.gen(function* () {
				const t = yield* TestWorkspace;
				yield* compute(t);
				assert.equal(yield* entitled(t, 'MEDICAL_LEAVE'), band('MEDICAL_LEAVE', SERVED));
				assert.equal(
					yield* entitled(t, 'HOSPITALIZATION_LEAVE'),
					lookupOf('HOSPITALIZATION_LEAVE').grant_days
				);
				assert.equal(yield* entitled(t, 'ANNUAL_LEAVE'), band('ANNUAL_LEAVE', SERVED));
				const { leave = {} } = yield* accountsIn(t);
				assert.equal(leave['NPL'], undefined);
				assert.equal(leave['MATERNITY_LEAVE'], undefined);
			}).pipe(Effect.provide(workspace({ seed, now: NOW })));
		}
	);

	it.live('a second run writes nothing', () => {
		const seed = seedOf('2023-01-01');
		return Effect.gen(function* () {
			const t = yield* TestWorkspace;
			yield* compute(t);
			const first = yield* ledgerRows(t);
			const held = yield* accountsIn(t);
			const [before] = (yield* storedQuery(t, { employee_balance: { limit: 1 } })).employee_balance
				.rows;
			yield* compute(t);
			yield* compute(t);
			assert.equal((yield* ledgerRows(t)).length, first.length);
			assert.deepEqual(yield* accountsIn(t), held);
			const [after] = (yield* storedQuery(t, { employee_balance: { limit: 1 } })).employee_balance
				.rows;
			assert.equal(after?.revision, before?.revision);
		}).pipe(Effect.provide(workspace({ seed, now: NOW })));
	});

	it.live('days taken stay taken', () => {
		const seed = seedOf('2023-01-01');
		return Effect.gen(function* () {
			const t = yield* TestWorkspace;
			yield* compute(t);
			yield* take(t, 'MEDICAL_LEAVE', '2026-11-03');
			yield* t.run_due();
			yield* compute(t);
			const accounts = yield* accountsIn(t);
			const owed = band('MEDICAL_LEAVE', SERVED);
			assert.equal(measureOf(accounts, 'leave', 'MEDICAL_LEAVE', 'entitled'), owed);
			assert.equal(measureOf(accounts, 'leave', 'MEDICAL_LEAVE', 'used'), 1);
			assert.equal(
				leftIn(
					accounts.leave?.MEDICAL_LEAVE?.[
						periodOn(
							{ window: 'CALENDAR_YEAR' },
							{ scope: 'ZL', started: '2023-01-01', events: [] },
							'2026-11-06'
						)
					]
				),
				owed - 1
			);
		}).pipe(Effect.provide(workspace({ seed, now: NOW })));
	});

	it.live('a leaver keyed after their last day is worked out on that day, once', () => {
		const base = seedOf('2023-01-01');
		const seed: Seed = {
			...base,
			employment: (base.employment ?? []).map((row) => ({
				...row,
				effective_range: { from: '2023-01-01', to: '2026-06-30' },
				ending: RESIGNED
			}))
		};
		return Effect.gen(function* () {
			const t = yield* TestWorkspace;
			yield* compute(t);
			const rows = yield* ledgerRows(t);
			// the year they left is worked out to their last day, through the same difference posting as anyone's
			assert.ok(rows.length > 0);
			assert.ok(
				rows.every((row) => String(row.effective_on) <= '2026-06-30'),
				JSON.stringify(rows)
			);
			yield* compute(t);
			assert.equal((yield* ledgerRows(t)).length, rows.length, 'a second sync posts nothing more');
		}).pipe(Effect.provide(workspace({ seed, now: NOW })));
	});

	it.live(
		'their leave is counted from the day HR says: a year since then carries what it left',
		() => {
			const seed = seedOf('2023-01-01');
			return Effect.gen(function* () {
				const t = yield* TestWorkspace;
				const annual = accountsIn(t).pipe(Effect.map(({ leave }) => leave?.['ANNUAL_LEAVE']));
				yield* compute(t);
				const own = { entitled: band('ANNUAL_LEAVE', SERVED) };
				assert.deepEqual(yield* annual, { 'ZL.S.2026-01-01': own });
				// the day HR moves it back, the year before is worked out too
				const { employee_balance } = yield* storedQuery(t, { employee_balance: { limit: 1 } });
				yield* (yield* t.as(t.member(['hr_controller']))).act({
					'employee_balance.update': employee_balance.rows.map((target) => ({
						target,
						set: { kept_from: PlainDate.make('2025-06-01') }
					}))
				});
				yield* t.run_due();
				const before = band('ANNUAL_LEAVE', SERVED - 12);
				assert.deepEqual(yield* annual, {
					'ZL.S.2025-01-01': { entitled: before },
					'ZL.S.2026-01-01': { ...own, carried: before }
				});
				yield* take(t, 'ANNUAL_LEAVE', '2025-12-30');
				yield* t.run_due();
				assert.deepEqual(yield* annual, {
					'ZL.S.2025-01-01': { entitled: before, used: 1 },
					'ZL.S.2026-01-01': { ...own, carried: before - 1 }
				});
			}).pipe(Effect.provide(workspace({ seed, now: NOW })));
		}
	);

	/** A workspace loaded in January with what its ledger held, and no day the leave is counted from. */
	const loaded = (
		started: string,
		rows: readonly {
			code: string;
			period: PeriodKey;
			amount: number;
			by: 'entitlement' | 'manual';
		}[]
	): Seed => {
		const base = seedOf(started);
		const [{ id = null } = {}] = base.employee_balance ?? [];
		const ledger_entry = rows.map(({ by, ...row }, at) => ({
			id: uuid(810 + at),
			balance_id: id,
			...row,
			operation: 'ADD' as const,
			account: 'leave',
			measure: 'entitled' as const,
			unit: 'DAY' as const,
			effective_on: '2025-12-31',
			source:
				by === 'manual' ? `manual:${at}` : `entitlement:${String(id)}:${row.code}:${row.period}`
		}));
		return {
			...base,
			ledger_entry,
			employee_balance: (base.employee_balance ?? []).map((row) => ({
				...row,
				account: apply({}, ledger_entry)
			}))
		};
	};
	const january = (seed: Seed) =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			yield* compute(t);
			const { employee_balance } = yield* storedQuery(t, { employee_balance: { limit: 1 } });
			const { leave } = yield* accountsIn(t);
			return { since: employee_balance.rows[0]?.kept_from, leave };
		}).pipe(Effect.provide(workspace({ seed, now: '2026-01-15T02:00:00.000Z' })));

	it.live(
		'a first sync in January carries the leave years a rule gave days in, and opens no older one',
		() =>
			Effect.gen(function* () {
				const [annual, medical] = [band('ANNUAL_LEAVE', 23), band('MEDICAL_LEAVE', 30)];
				const { since, leave } = yield* january(
					loaded('2023-06-15', [
						{ code: 'ANNUAL_LEAVE', period: 'ZL.S.2024-06-15', amount: annual, by: 'entitlement' },
						{ code: 'MEDICAL_LEAVE', period: 'ZL.Y.2025-01-01', amount: medical, by: 'entitlement' }
					])
				);
				assert.equal(since, '2025-06-14');
				assert.deepEqual(leave?.['ANNUAL_LEAVE'], {
					'ZL.S.2024-06-15': { entitled: annual },
					'ZL.S.2025-06-15': { entitled: band('ANNUAL_LEAVE', 31), carried: annual }
				});
				assert.deepEqual(leave?.['MEDICAL_LEAVE'], {
					'ZL.Y.2025-01-01': { entitled: medical },
					'ZL.Y.2026-01-01': { entitled: band('MEDICAL_LEAVE', 31) }
				});
			})
	);

	it.live(
		'a first sync in January carries what HR wrote was left, and gives nothing beside it',
		() =>
			Effect.gen(function* () {
				const { since, leave } = yield* january(
					loaded('2023-01-01', [
						{ code: 'ANNUAL_LEAVE', period: 'ZL.S.2025-01-01', amount: 3, by: 'manual' }
					])
				);
				assert.equal(since, '2026-01-15');
				assert.deepEqual(leave?.['ANNUAL_LEAVE'], {
					'ZL.S.2025-01-01': { entitled: 3 },
					'ZL.S.2026-01-01': { entitled: band('ANNUAL_LEAVE', SERVED), carried: 3 }
				});
				assert.deepEqual(Object.keys(leave?.['MEDICAL_LEAVE'] ?? {}), ['ZL.Y.2026-01-01']);
			})
	);
});

describe('run for one person', () => {
	const OTHER = uuid(800);
	const two = (): Seed => {
		const seed = seedOf('2023-01-01');
		const profile = seed.employee_profile?.[0] ?? {};
		const stint = seed.employment?.[0] ?? {};
		const agreed = seed.contract_terms?.[0] ?? {};
		const told = seed.statutory_parameters?.[0] ?? {};
		const balance = seed.employee_balance?.[0] ?? {};
		return {
			...seed,
			employee_profile: [
				...(seed.employee_profile ?? []),
				{ ...profile, id: OTHER, name: 'Other', user_id: null, email: 'other@example.test' }
			],
			employment: [
				...(seed.employment ?? []),
				{ ...stint, id: uuid(801), employee_id: OTHER, employee_number: 'W2' }
			],
			contract_terms: [
				...(seed.contract_terms ?? []),
				{ ...agreed, id: uuid(803), employment_id: uuid(801) }
			],
			statutory_parameters: [
				...(seed.statutory_parameters ?? []),
				{ ...told, id: uuid(804), employment_id: uuid(801) }
			],
			employee_balance: [
				...(seed.employee_balance ?? []),
				{ ...balance, id: uuid(802), employee_id: OTHER }
			]
		};
	};
	it.live('moves that person and nobody else, and repeats safely', () => {
		const seed = two();
		const person = idOf('employee_profile', uuid(4));
		return Effect.gen(function* () {
			const t = yield* TestWorkspace;
			const admin = yield* t.as(t.admin);
			const start = admin
				.run('ledger', { employees: [person] }, JobResult)
				.pipe(Effect.andThen(t.run_due()));
			yield* start;
			const owed = band('MEDICAL_LEAVE', SERVED);
			assert.equal(yield* entitled(t, 'MEDICAL_LEAVE', uuid(4)), owed);
			assert.equal(yield* entitled(t, 'MEDICAL_LEAVE', OTHER), 0);
			const once = (yield* ledgerRows(t)).length;
			yield* start;
			assert.equal((yield* ledgerRows(t)).length, once);
			yield* compute(t);
			assert.equal(yield* entitled(t, 'MEDICAL_LEAVE', OTHER), owed);
		}).pipe(Effect.provide(workspace({ seed, now: NOW })));
	});
});

describe('a write to the stint', () => {
	it.live('computes that person only', () => {
		const base = seedOf('2023-01-01');
		const seed: Seed = {
			...base,
			employment: (base.employment ?? []).map((row) => ({
				...row,
				effective_range: { from: '2023-01-01', to: '2026-12-31' },
				ending: RESIGNED
			}))
		};
		return Effect.gen(function* () {
			const t = yield* TestWorkspace;
			assert.equal((yield* ledgerRows(t)).length, 0);
			const [stint] = (yield* storedQuery(t, {
				employment: { where: { id: { eq: EMPLOYMENT } }, limit: 1 }
			})).employment.rows;
			assert.ok(stint !== undefined);
			const admin = yield* t.as(t.admin);
			yield* admin.act({
				'employment.update': [{ target: stint, set: { employee_number: 'W1-R' } }]
			});
			yield* t.run_due();
			assert.equal(yield* entitled(t, 'MEDICAL_LEAVE'), band('MEDICAL_LEAVE', SERVED));
		}).pipe(Effect.provide(workspace({ seed, now: NOW })));
	});
});

describe('the events that call it', () => {
	it.live('a newcomer has their leave once they are hired', () => {
		const seed = seedOf('2023-01-01');
		return Effect.gen(function* () {
			const t = yield* TestWorkspace;
			const admin = yield* t.as(t.admin);
			yield* admin.act({
				'employee_profile.create': [
					{
						name: 'New',
						email: 'new@example.test',
						date_of_birth: PlainDate.make('1990-01-01'),
						gender: 'MALE',
						bank: {
							bank_name: 'Bank',
							bank_code: '001',
							bank_account_number: '2',
							bank_account_name: 'New'
						}
					}
				]
			});
			const person = (yield* storedQuery(t, {
				employee_profile: { where: { name: { eq: 'New' } }, limit: 1 }
			})).employee_profile.rows[0];
			assert.ok(person !== undefined);
			// a hire is one write: the stint with its first terms and what the law is told
			yield* admin.act({
				'employment.create': [
					{
						employee_id: person.id,
						entity_id: ENTITY,
						employee_number: 'W2',
						service_started_on: PlainDate.make('2026-11-02'),
						effective_range: { from: PlainDate.make('2026-11-02'), to: null },
						terms: [
							{
								effective_from: PlainDate.make('2026-11-02'),
								engagement: 'EMPLOYEE',
								pay_group_id: idOf('pay_group', PAY_GROUP),
								...agreedTerms(3120, 'MANUAL_LABOUR')
							}
						],
						parameters: [
							{
								effective_from: PlainDate.make('2026-11-02'),
								parameters: { residency_status: 'CITIZEN', marital_status: 'SINGLE' }
							}
						]
					}
				]
			});
			yield* t.run_due();
			assert.equal(yield* entitled(t, 'MEDICAL_LEAVE', person.id), band('MEDICAL_LEAVE', 0));
			assert.equal(yield* entitled(t, 'NPL', person.id), 0);
		}).pipe(Effect.provide(workspace({ seed, now: NOW })));
	});

	it.live(
		'the day a band is reached the sync wakes itself and picks it up: nobody writes anything',
		() => {
			const seed = seedOf('2024-10-15');
			// 23 completed months on 14 October, 24 on the 15th: the fixture row's next band
			const before = band('MEDICAL_LEAVE', 23);
			const after = band('MEDICAL_LEAVE', 24);
			assert.notEqual(before, after);
			return Effect.gen(function* () {
				const t = yield* TestWorkspace;
				yield* compute(t);
				assert.equal(yield* entitled(t, 'MEDICAL_LEAVE'), before);
				t.clock.set('2026-10-15T02:00:00.000Z');
				yield* t.run_due();
				assert.equal(yield* entitled(t, 'MEDICAL_LEAVE'), after);
			}).pipe(Effect.provide(workspace({ seed, now: '2026-10-14T02:00:00.000Z' })));
		}
	);

	it.live(
		'a row whose own rule turns on a day no one could list wakes the sync on that day',
		() => {
			const base = seedOf('2023-01-01');
			const seed = {
				...base,
				...lawWith(base, {
					leave_catalog: {
						HOSPITALIZATION_LEAVE: {
							lookup: {
								...lookupOf('HOSPITALIZATION_LEAVE'),
								entitlement: "return ctx.as_of >= '2026-11-19' ? 5 : 3;"
							}
						}
					}
				})
			};
			return Effect.gen(function* () {
				const t = yield* TestWorkspace;
				yield* compute(t);
				assert.equal(yield* entitled(t, 'HOSPITALIZATION_LEAVE'), 3);
				// the day before, nothing is due
				t.clock.set('2026-11-18T02:00:00.000Z');
				yield* t.run_due();
				assert.equal(yield* entitled(t, 'HOSPITALIZATION_LEAVE'), 3);
				t.clock.set('2026-11-19T02:00:00.000Z');
				yield* t.run_due();
				assert.equal(yield* entitled(t, 'HOSPITALIZATION_LEAVE'), 5);
			}).pipe(Effect.provide(workspace({ seed, now: NOW })));
		}
	);

	it.live(
		'a row that cannot be worked out for a person raises a task, and every other row still syncs',
		() => {
			const base = seedOf('2023-01-01');
			const seed = {
				...base,
				...lawWith(base, {
					leave_catalog: {
						HOSPITALIZATION_LEAVE: {
							lookup: {
								...lookupOf('HOSPITALIZATION_LEAVE'),
								entitlement: 'return ctx.lookup.no_such_key;'
							}
						}
					}
				})
			};
			return Effect.gen(function* () {
				const t = yield* TestWorkspace;
				yield* compute(t);
				assert.equal(yield* entitled(t, 'HOSPITALIZATION_LEAVE'), 0);
				assert.equal(yield* entitled(t, 'MEDICAL_LEAVE'), band('MEDICAL_LEAVE', SERVED));
				const tasks = (yield* storedQuery(t, {
					obligation: { limit: 100 }
				})).obligation.rows.filter((row) => row.occurrence_key.startsWith('entitlement-failure:'));
				assert.equal(tasks.length, 1);
				assert.match(String(tasks[0]?.title), /HOSPITALIZATION_LEAVE/);
				// the next pass raises it no second time
				yield* compute(t);
				assert.equal(
					(yield* storedQuery(t, { obligation: { limit: 100 } })).obligation.rows.filter((row) =>
						row.occurrence_key.startsWith('entitlement-failure:')
					).length,
					1
				);
			}).pipe(Effect.provide(workspace({ seed, now: NOW })));
		}
	);

	it.live('a failed workspace pass raises one task without exposing raw error details', () => {
		const base = seedOf('2023-01-01');
		// a movement in no window the ledger knows: reading it back fails the whole pass, not one row of it
		const seed = {
			...base,
			ledger_entry: [
				{
					id: uuid(700),
					balance_id: uuid(5),
					operation: 'ADD',
					account: 'leave',
					code: 'ANNUAL_LEAVE',
					period: 'no window',
					measure: 'entitled',
					amount: '1',
					unit: 'DAY',
					effective_on: '2026-01-01',
					source: 'manual:broken'
				}
			]
		};
		return Effect.gen(function* () {
			const t = yield* TestWorkspace;
			const admin = yield* t.as(t.admin);
			for (let pass = 0; pass < 2; pass++) {
				yield* admin.run('ledger', {}, JobResult);
				yield* dueFailing(t, 'ledger');
			}
			const tasks = (yield* storedQuery(t, {
				obligation: { limit: 100 }
			})).obligation.rows.filter((row) => row.occurrence_key.startsWith('ledger-failure:'));
			assert.deepEqual(
				tasks.map((row) => row.title),
				['Ledger sync failed. Ask the HR manager to review the failed run.']
			);
			assert.equal(yield* entitled(t, 'MEDICAL_LEAVE'), 0, 'nothing of the pass was written');
		}).pipe(Effect.provide(workspace({ seed, now: NOW })));
	});

	it.live('1 January opens a new key, and the old window stays', () => {
		// the one 1 January inside the law the template holds is 2026's
		const seed = seedOf('2023-01-01');
		// two completed years on 1 January 2025, three on the next
		const [last, next] = [
			band('MEDICAL_LEAVE', 24, '2025-12-06'),
			band('MEDICAL_LEAVE', 36, '2025-12-06')
		];
		return Effect.gen(function* () {
			const t = yield* TestWorkspace;
			yield* compute(t);
			yield* take(t, 'MEDICAL_LEAVE', '2025-12-03');
			yield* t.run_due();
			t.clock.set('2026-01-01T02:00:00.000Z');
			yield* compute(t);
			const held = (yield* accountsIn(t)).leave?.['MEDICAL_LEAVE'];
			assert.deepEqual(held, {
				'ZL.Y.2025-01-01': { entitled: last, used: 1 },
				'ZL.Y.2026-01-01': { entitled: next }
			});
			const movement = (yield* ledgerRows(t)).find(
				(row) => row.code === 'MEDICAL_LEAVE' && row.period === 'ZL.Y.2026-01-01'
			);
			assert.equal(movement?.operation, 'ADD');
			assert.equal(movement?.measure, 'entitled');
			assert.equal(decimalNumber(movement?.amount), next);
		}).pipe(Effect.provide(workspace({ seed, now: '2025-12-06T02:00:00.000Z' })));
	});
});

describe('posting', () => {
	const seed = seedOf('2023-01-01');
	it.live('a real HR controller’s leave posts', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			yield* compute(t);
			yield* take(t, 'MEDICAL_LEAVE', '2026-11-03', t.member(['hr_controller']));
			yield* t.run_due();
			assert.equal(measureOf(yield* accountsIn(t), 'leave', 'MEDICAL_LEAVE', 'used'), 1);
			const [row] = (yield* ledgerRows(t)).filter((item) => item.measure === 'used');
			assert.equal(row?.operation, 'ADD');
			assert.match(String(row?.source), /^leave_catalog_entry:/);
		}).pipe(Effect.provide(workspace({ seed, now: NOW })))
	);

	it.live(
		'rides in the writer’s own write, yet the writer holds no write to the ledger or the balance',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				const member = t.member(['hr_controller']);
				const hr = yield* t.as(member);
				yield* compute(t);
				yield* take(t, 'MEDICAL_LEAVE', '2026-11-03', member);
				yield* t.run_due();
				const [entry] = (yield* storedQuery(t, { leave_catalog_entry: { limit: 1 } }))
					.leave_catalog_entry.rows;
				const [posted] = (yield* ledgerRows(t)).filter((row) => row.measure === 'used');
				const [balance] = (yield* storedQuery(t, { employee_balance: { limit: 1 } }))
					.employee_balance.rows;
				assert.ok(entry !== undefined && posted !== undefined && balance !== undefined);
				assert.equal(entry.created_by, member.id);
				assert.equal(posted.created_by, member.id);
				assert.equal(balance.updated_by, member.id);
				// of the balance HR writes only the day it is counted from; and the ledger takes from HR only a manual adjustment's own shape
				assert.match(
					String(
						yield* Effect.flip(
							hr.act({ 'employee_balance.update': [{ target: balance, set: { account: {} } }] })
						)
					),
					/You may not write account/
				);
				assert.match(
					String(
						yield* Effect.flip(
							hr.act({
								'ledger_entry.create': [
									{
										balance_id: balance.id,
										operation: 'ADD',
										account: 'leave',
										code: 'MEDICAL_LEAVE',
										period: posted.period,
										measure: 'used',
										amount: '1',
										unit: 'DAY',
										effective_on: PlainDate.make('2026-11-03'),
										source: 'by hand'
									}
								]
							})
						)
					),
					/Its period and source are worked out, never typed/
				);
			}).pipe(Effect.provide(workspace({ seed, now: NOW })))
	);
});

describe('leave asked ahead', () => {
	it.live(
		'of a leave year not opened yet is judged by what that year’s rule gives: as many days as it will open with are taken, and one more is refused',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				yield* compute(t);
				// the weekdays of January 2027, the first month of this person's next service year
				const weekdays = Array.from(
					{ length: 26 },
					(_, n) => `2027-01-${String(n + 4).padStart(2, '0')}`
				).filter((day) => ![0, 6].includes(new Date(`${day}T00:00:00Z`).getUTCDay()));
				let taken = 0;
				let refusal = '';
				for (const day of weekdays) {
					const answer = yield* Effect.exit(take(t, 'ANNUAL_LEAVE', day));
					if (answer._tag === 'Failure') {
						refusal = String(answer.cause);
						break;
					}
					taken++;
				}
				assert.ok(taken > 0);
				assert.match(
					refusal,
					/ANNUAL_LEAVE: the leave year of 2027-01-\d\d holds \d+ by that day, and \d+ are asked of it\. Days carried into it can be booked once it opens\./
				);
				// the year opens with exactly what could be asked of it, so nothing is below zero
				t.clock.set('2027-01-02T02:00:00.000Z');
				yield* t.run_due();
				const opened = (yield* accountsIn(t)).leave?.['ANNUAL_LEAVE']?.['ZL.S.2027-01-01'];
				assert.equal(opened?.['entitled'], taken);
				assert.equal(opened?.['used'], taken);
			}).pipe(Effect.provide(workspace({ seed: seedOf('2023-01-01'), now: NOW })))
	);
	it.live(
		'a day before the service a row asks for gives nothing to take, and a day after it does',
		() => {
			const base = seedOf('2026-10-01');
			const seed = {
				...base,
				...lawWith(base, {
					leave_catalog: {
						HOSPITALIZATION_LEAVE: {
							// a flat figure after three months' service, whatever the row's own rule says
							lookup: {
								entitlement: null,
								service_bands: null,
								grant_days: 60,
								eligibility_months: 3
							}
						}
					}
				})
			};
			return Effect.gen(function* () {
				const t = yield* TestWorkspace;
				yield* compute(t);
				assert.equal(yield* entitled(t, 'HOSPITALIZATION_LEAVE'), 0);
				assert.match(
					String(yield* Effect.flip(take(t, 'HOSPITALIZATION_LEAVE', '2026-12-15'))),
					/HOSPITALIZATION_LEAVE: the leave year of 2026-12-15 holds 0 by that day/
				);
				yield* take(t, 'HOSPITALIZATION_LEAVE', '2027-01-04');
			}).pipe(Effect.provide(workspace({ seed, now: NOW })));
		}
	);
	describe('in a year already open, a first year earned by the month', () => {
		const base = seedOf('2026-09-01');
		const seed = {
			...base,
			...lawWith(base, {
				leave_catalog: {
					ANNUAL_LEAVE: {
						lookup: {
							...lookupOf('ANNUAL_LEAVE'),
							entitlement: null,
							part_time_service_bands: null,
							window: 'SERVICE_YEAR',
							service_bands: [{ service_months: 12, days: 12 }],
							proration: 'COMPLETED_MONTHS',
							first_year_days: 12
						}
					}
				}
			})
		};
		/** Weekdays of May 2027, booked one at a time until one is refused: the days taken and the refusal. */
		const bookMay = (t: Kit) =>
			Effect.gen(function* () {
				const weekdays = Array.from(
					{ length: 31 },
					(_, n) => `2027-05-${String(n + 1).padStart(2, '0')}`
				).filter((day) => ![0, 6].includes(new Date(`${day}T00:00:00Z`).getUTCDay()));
				const taken: string[] = [];
				for (const day of weekdays) {
					const answer = yield* Effect.exit(take(t, 'ANNUAL_LEAVE', day));
					if (answer._tag === 'Failure') return { taken, refusal: String(answer.cause) };
					taken.push(day);
				}
				return { taken, refusal: '' };
			});
		it.live(
			'a day ahead is judged by what the year holds by that day: more than today’s figure is taken, and one more is refused',
			() =>
				Effect.gen(function* () {
					const t = yield* TestWorkspace;
					yield* compute(t);
					const today = yield* entitled(t, 'ANNUAL_LEAVE');
					const { taken, refusal } = yield* bookMay(t);
					const [, on, holds, asked] =
						/ANNUAL_LEAVE: the leave year of (\S+) holds (\d+) by that day, and (\d+) are asked of it\.\)/.exec(
							refusal
						) ?? [];
					assert.ok(on !== undefined, refusal);
					assert.equal(Number(holds), taken.length);
					assert.equal(Number(asked), taken.length + 1);
					assert.ok(taken.length > today, `${taken.length} days taken, ${today} held today`);
					// the last day booked comes: the year holds every day taken of it, and no more is taken than it holds
					const last = taken.at(-1);
					assert.ok(last !== undefined);
					t.clock.set(`${last}T02:00:00.000Z`);
					yield* t.run_due();
					assert.equal(yield* entitled(t, 'ANNUAL_LEAVE'), taken.length);
				}).pipe(Effect.provide(workspace({ seed, now: NOW })))
		);
		it.live('an earlier day is refused where it would leave a day booked later short', () =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				yield* compute(t);
				const { taken } = yield* bookMay(t);
				assert.ok(taken.length > 0);
				// January holds days of its own, but every day of May is spoken for
				assert.match(
					String(yield* Effect.flip(take(t, 'ANNUAL_LEAVE', '2027-01-05'))),
					/ANNUAL_LEAVE: the leave year of 2027-05-\d\d holds \d+ by that day/
				);
			}).pipe(Effect.provide(workspace({ seed, now: NOW })))
		);
	});
});

describe('the person’s dependants', () => {
	const family = (members: readonly JsonObject[]): Seed => {
		const seed = pack('ZL', 'Asia/Kuala_Lumpur', terms, { family: members }, [], []);
		return {
			...seed,
			statutory_parameters: withParameters(seed, { marital_status: 'MARRIED' })
		};
	};
	it.live('a child born mid-year opens the leave of its birth', () => {
		const seed = family([
			{ relation: 'SPOUSE', has_income: true },
			{ relation: 'CHILD', born_on: '2026-07-15' }
		]);
		return Effect.gen(function* () {
			const t = yield* TestWorkspace;
			yield* compute(t);
			// one child of the one birth: the whole grant its row states
			const grant = Number(lookupOf('PATERNITY_LEAVE', '2026-11-15').grant_days);
			assert.ok(grant > 0);
			assert.equal(yield* entitled(t, 'PATERNITY_LEAVE'), grant);
		}).pipe(Effect.provide(workspace({ seed, now: '2026-11-20T02:00:00.000Z' })));
	});
	it.live('a date of birth after today is refused: a child not yet born has an expected date', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			const admin = yield* t.as(t.admin);
			const [person] = (yield* storedQuery(t, { employee_profile: { limit: 1 } })).employee_profile
				.rows;
			assert.ok(person !== undefined);
			const born = (born_on: string) =>
				admin.act({
					'dependant.create': [
						{ employee_id: person.id, relation: 'CHILD', born_on: PlainDate.unsafe(born_on) }
					]
				});
			const refused = yield* Effect.flip(born('2026-12-25'));
			assert.equal(refused._tag, 'ActRefused');
			yield* born('2026-11-20');
		}).pipe(
			Effect.provide(
				workspace({
					seed: lawWith(family([]), { lookup: { event_kinds: ['CHILD_BIRTH'] } }),
					now: '2026-11-20T02:00:00.000Z'
				})
			)
		)
	);
	it.live(
		'an event of a kind the law does not name raises a task: it would open nothing in silence',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				yield* recordEvents(t, [
					{ kind: 'Child birth', on: '2026-07-15' },
					{ kind: 'CHILD_BIRTH', on: '2026-08-15' }
				]);
				yield* t.run_due();
				const tasks = (yield* storedQuery(t, {
					obligation: { limit: 100 }
				})).obligation.rows.filter((row) => row.occurrence_key.startsWith('event-kind:'));
				assert.deepEqual(
					tasks.map((row) => row.occurrence_key.split(':').slice(2).join(':')),
					['Child birth:2026-07-15']
				);
			}).pipe(
				Effect.provide(
					workspace({
						seed: lawWith(family([]), { lookup: { event_kinds: ['CHILD_BIRTH'] } }),
						now: '2026-11-20T02:00:00.000Z'
					})
				)
			)
	);
});
