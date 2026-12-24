// A posting can run again: the ledger sync runs once more from the start. Whatever it posted stands, once. Every balance is its ledger: a movement and its balance commit as one write.
import assert from 'node:assert/strict';
import { describe, it } from '@effect/vitest';
import { PlainDate } from '@norbital-ai/fuselage';
import { TestWorkspace, type Kit } from '@norbital-ai/fuselage-cli/test';
import { Effect, Exit } from 'effect';
import type { Accounts } from '../../src/data/model/employee_profile/employee_balance/service/core.ts';
import { idOf } from '../../src/lib/reads.ts';
import { dropped, pay, run, slip } from '../pay_kit.ts';
import {
	ENTITY,
	accountsIn,
	lawWith,
	ledgerRows,
	measureOf,
	pack,
	recordEvents,
	syncAll,
	uuid,
	wholeDays,
	workspace,
	leaveCreate,
	flat,
	projection,
	storedQuery,
	current,
	decimalNumber,
	packTerms,
	withParameters
} from '../kit.ts';

const NOW = '2026-11-20T02:00:00.000Z';
const EMPLOYMENT = idOf('employment', uuid(6));
const terms = packTerms(3120);
type Seed = ReturnType<typeof pack>;
/** EMERGENCY_LEAVE is varied to draw on ANNUAL_LEAVE's balance (`lookup.accounts`): a row that counts against another. */
const DRAWS = 'EMERGENCY_LEAVE';
const seedOf = (account: Accounts): Seed => {
	const seed = pack('ZL', 'Asia/Kuala_Lumpur', terms, {}, [], []);
	return {
		...lawWith(seed, {
			leave_catalog: {
				[DRAWS]: {
					description: 'A day funded from the annual balance.',
					paid_share: '1',
					subtotal: 'WAGE_ARREARS',
					lookup: {
						unit: 'DAY',
						window: 'SERVICE_YEAR',
						accounts: [{ account: 'leave', code: 'ANNUAL_LEAVE', measure: 'used' }]
					}
				}
			}
		}),
		// a married woman, so a birth opens leave
		employee_profile: (seed.employee_profile ?? []).map((row) => ({ ...row, gender: 'FEMALE' })),
		statutory_parameters: withParameters(seed, { marital_status: 'MARRIED' }),
		employee_balance: (seed.employee_balance ?? []).map((row) => ({ ...row, account }))
	};
};
// the service year the stint's start on 1 January 2025 reaches in 2026
const WINDOW = 'ZL.S.2026-01-01';
const HOLDS = seedOf({ leave: { ANNUAL_LEAVE: { [WINDOW]: { entitled: 12 } } } });
const EMPTY = seedOf({});
const take = (t: Kit, code: string, ...dates: string[]) =>
	Effect.flatMap(t.as(t.admin), (admin) =>
		admin.act({
			'leave_catalog_entry.create': [
				leaveCreate({
					entity_id: ENTITY,
					employment_id: EMPLOYMENT,
					catalog_code: code,
					days: wholeDays(...dates)
				})
			]
		})
	);
const used = (t: Kit) =>
	accountsIn(t).pipe(
		Effect.map((accounts) => accounts.leave?.['ANNUAL_LEAVE']?.[WINDOW]?.['used'])
	);
const leaveRows = (t: Kit, code: string) =>
	ledgerRows(t).pipe(
		Effect.map((rows) =>
			rows
				.filter((row) => row.account === 'leave' && row.code === code)
				.map((row) => `${row.operation} ${row.measure} ${decimalNumber(row.amount)}`)
				.toSorted()
		)
	);
const firstEntry = (t: Kit) =>
	storedQuery(t, { leave_catalog_entry: { limit: 1 } }).pipe(
		Effect.map(({ leave_catalog_entry }) => {
			const row = leave_catalog_entry.rows[0];
			assert.ok(row !== undefined);
			return row;
		})
	);
/** Lets each queued effect and posting finish its work, kills the host as it ends, runs it again once its lease has
 * lapsed, then the ledger sync once more from the start. */
const again = (t: Kit) =>
	Effect.gen(function* () {
		const killed = new Set<string>();
		for (;;) {
			const [queued] = yield* t.db.read([
				{
					// due now: the ledger's own next day is queued as well, and does not run in this wake
					text: `SELECT id::text AS id FROM sys_run WHERE state = 'queued' AND due_at <= $1::timestamptz AND (automation LIKE '%.effect.%' OR automation = 'ledger') ORDER BY due_at, id`,
					params: [t.clock.now()]
				}
			]);
			const id = (queued?.rows ?? [])
				.map((row) => String(row['id']))
				.find((run) => !killed.has(run));
			// a run queued behind a killed one waits for that one's lease: it runs after it, uncrashed
			if (id === undefined || Exit.isFailure(yield* Effect.exit(t.crash(id)))) break;
			killed.add(id);
		}
		assert.ok(killed.size > 0, 'nothing queued');
		t.clock.set(new Date(Date.parse(t.clock.now()) + 31 * 60_000).toISOString());
		yield* t.run_due();
		yield* syncAll(t);
	});
describe('a posting that runs again', () => {
	it.live('a leave entry is posted once', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			yield* take(t, 'ANNUAL_LEAVE', '2026-09-08', '2026-09-09');
			yield* again(t);
			assert.equal(yield* used(t), 2);
			assert.deepEqual(
				(yield* leaveRows(t, 'ANNUAL_LEAVE')).filter((row) => row.includes(' used ')),
				['ADD used 2']
			);
		}).pipe(Effect.provide(workspace({ seed: HOLDS, now: NOW })))
	);
	it.live('an entry a draft priced is HR’s to delete, and its posting is undone once', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			yield* take(t, 'ANNUAL_LEAVE', '2026-09-08', '2026-09-09');
			yield* run(t, '2026-09');
			assert.equal(yield* used(t), 2);
			yield* (yield* t.as(t.admin)).act({
				'leave_catalog_entry.delete': [{ target: yield* firstEntry(t) }]
			});
			yield* again(t);
			assert.equal(yield* used(t), 0);
		}).pipe(Effect.provide(workspace({ seed: HOLDS, now: NOW })))
	);
	it.live('a recorded fact opens its days once', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			yield* recordEvents(t, [{ kind: 'CHILD_BIRTH', on: '2026-09-02' }]);
			yield* again(t);
			const opened = measureOf(yield* accountsIn(t), 'leave', 'MATERNITY_LEAVE', 'entitled');
			assert.ok(opened > 0);
			assert.deepEqual(yield* leaveRows(t, 'MATERNITY_LEAVE'), [`ADD entitled ${opened}`]);
		}).pipe(Effect.provide(workspace({ seed: HOLDS, now: NOW })))
	);
	it.live(
		'a row that draws on another row posts there once, and gives it back with the entry',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				yield* take(t, DRAWS, '2026-09-08');
				yield* again(t);
				assert.equal(yield* used(t), 1);
				assert.deepEqual(yield* leaveRows(t, DRAWS), []);
				yield* (yield* t.as(t.admin)).act({
					'leave_catalog_entry.delete': [{ target: yield* firstEntry(t) }]
				});
				yield* again(t);
				assert.equal(yield* used(t), 0);
			}).pipe(Effect.provide(workspace({ seed: HOLDS, now: NOW })))
	);
	it.live('the leave a payslip settles at an exit is posted once, as its run closes', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			const admin = yield* t.as(t.admin);
			yield* syncAll(t);
			yield* admin.act({
				'employment.update': [
					{
						target: yield* current(t, 'employment', EMPLOYMENT),
						set: {
							effective_range: {
								from: PlainDate.make('2025-01-01'),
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
				]
			});
			const draft = yield* run(t, '2026-09');
			const settled = (yield* slip(t, '2026-09')).breakdown.cash_out?.[0]?.amount ?? 0;
			assert.ok(settled > 0);
			const usedRows = leaveRows(t, 'ANNUAL_LEAVE').pipe(
				Effect.map((rows) => rows.filter((row) => row.includes(' used ')))
			);
			assert.deepEqual(yield* usedRows, [], 'a draft posts nothing');
			yield* admin.act({
				'payroll_run.update': [
					{ target: yield* current(t, 'payroll_run', draft.id), set: { state: 'CLOSED' } }
				]
			});
			yield* again(t);
			assert.deepEqual(yield* usedRows, [`ADD used ${settled}`]);
		}).pipe(Effect.provide(workspace({ seed: EMPTY, now: NOW })))
	);
});

describe('a balance is its ledger', () => {
	it.live('from nothing, through a year of entries, facts, runs and corrections', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			const admin = yield* t.as(t.admin);
			yield* syncAll(t);
			yield* take(t, 'ANNUAL_LEAVE', '2026-08-04', '2026-08-05');
			yield* t.run_due();
			const first = yield* firstEntry(t);
			yield* take(t, 'ANNUAL_LEAVE', '2026-08-06');
			const { leave_catalog_entry: later } = yield* storedQuery(t, {
				leave_catalog_entry: { limit: 2 }
			});
			const second = later.rows.find((row) => row.id !== first.id);
			assert.ok(second !== undefined);
			yield* admin.act({ 'leave_catalog_entry.delete': [{ target: second }] });
			yield* t.run_due();
			yield* recordEvents(t, [
				{ kind: 'CHILD_BIRTH', on: '2026-09-02' },
				{ kind: 'CHILD_BIRTH_NO_ALLOWANCE', on: '2026-09-03' }
			]);
			yield* t.run_due();
			yield* recordEvents(t, [{ kind: 'CHILD_BIRTH', on: '2026-09-02' }]);
			yield* t.run_due();
			yield* dropped(t, yield* run(t, '2026-09'));
			yield* pay(t, '2026-09');
			assert.ok((yield* ledgerRows(t)).length > 0);
			assert.deepEqual(flat(yield* accountsIn(t)), yield* projection(t));
		}).pipe(Effect.provide(workspace({ seed: EMPTY, now: NOW })))
	);
});
