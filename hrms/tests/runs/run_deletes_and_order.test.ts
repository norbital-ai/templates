// What a run may and may not do to the runs around it: every case goes through `payroll_run` and reads what it left.
import assert from 'node:assert/strict';
import { describe, it } from '@effect/vitest';
import { PlainDate, type Id } from '@norbital-ai/fuselage';
import { JobResult, TestWorkspace, type Kit } from '@norbital-ai/fuselage-cli/test';
import { Effect, Schema } from 'effect';
import { isJsonObject } from '../../src/lib/foundation.ts';
import { payDateOf } from '../../src/data/model/payroll_run/service/pay_cycle.ts';
import { PayslipBreakdown } from '../../src/data/model/payroll_run/service/payslip_breakdown.ts';
import { idOf } from '../../src/lib/reads.ts';
import {
	ENTITY,
	accountsIn,
	lawWith,
	ledgerRows,
	pack,
	uuid,
	workspace,
	storedQuery,
	keyOf,
	current,
	packTerms,
	withSecond,
	withSister
} from '../kit.ts';

const OTHER = idOf('entity', uuid(900));
const SECOND = idOf('employment', uuid(906));
const FIRST = idOf('employment', uuid(6));
const MOVED = idOf('employment', uuid(907));

const base = () =>
	pack(
		'MY',
		'Asia/Kuala_Lumpur',
		{ ...packTerms(2800, 'MANUAL_LABOUR'), normal_hours_per_week: 48, normal_days_per_week: 6 },
		{},
		[],
		[]
	);
type Seed = ReturnType<typeof base>;
const stintOf = (seed: Seed) => seed.employment?.[0] ?? {};
const termsOf = (seed: Seed) => seed.contract_terms?.[0] ?? {};
const parametersOf = (seed: Seed) => seed.statutory_parameters?.[0] ?? {};

/** A second person in the same entity. */
const twoPeople = (): Seed => withSecond(base());

/** The same person moves to a sister company in the same jurisdiction on the first of March. */
const moved = (): Seed => {
	// the sister company has its own payroll, on the same schedule
	const seed = withSister(base());
	return {
		...seed,
		// the stint with the first company ends with February; a new one with its sister starts the next day
		employment: [
			{ ...stintOf(seed), effective_range: { from: '2025-01-01', to: '2026-02-28' } },
			{
				...stintOf(seed),
				id: MOVED,
				entity_id: OTHER,
				effective_range: { from: '2026-03-01', to: null }
			}
		],
		contract_terms: [
			...(seed.contract_terms ?? []),
			{
				...termsOf(seed),
				id: uuid(914),
				employment_id: MOVED,
				effective_from: '2026-03-01',
				pay_group_id: uuid(908)
			}
		],
		statutory_parameters: [
			...(seed.statutory_parameters ?? []),
			{ ...parametersOf(seed), id: uuid(915), employment_id: MOVED, effective_from: '2026-03-01' }
		]
	};
};

const run = (t: Kit, entity: string, period: string) =>
	t
		.as(t.admin)
		.pipe(
			Effect.flatMap((caller) =>
				caller.act({
					'payroll_run.create': [{ entity_id: idOf('entity', entity), period, kind: 'ON_CYCLE' }]
				})
			)
		)
		.pipe(Effect.andThen(t.run_due()));
const runs = (t: Kit) =>
	storedQuery(t, { payroll_run: { limit: 100 } }).pipe(
		Effect.map((got) => [...got.payroll_run.rows].sort((a, b) => a.period.localeCompare(b.period)))
	);
const drop = (t: Kit, id: string) =>
	Effect.all([t.as(t.admin), current(t, 'payroll_run', idOf('payroll_run', id))]).pipe(
		Effect.flatMap(([caller, target]) => caller.act({ 'payroll_run.delete': [{ target }] }))
	);
/** The year's net pay each person's balance holds. */
const ytdNet = (t: Kit) =>
	storedQuery(t, { employee_balance: { limit: 10 } }).pipe(
		Effect.flatMap((got) =>
			Effect.forEach(got.employee_balance.rows, (row) =>
				accountsIn(t, row.employee_id).pipe(
					Effect.map((accounts) => accounts.pay?.['NET']?.['MY.Y.2026-01-01']?.['total'] ?? 0)
				)
			)
		)
	);
const lines = (slip: { readonly breakdown: unknown } | undefined) =>
	Schema.decodeUnknownSync(PayslipBreakdown)(slip?.breakdown).lines;

const payRun = (t: Kit, id: string) =>
	Effect.all([t.as(t.admin), current(t, 'payroll_run', idOf('payroll_run', id))]).pipe(
		Effect.flatMap(([caller, target]) =>
			caller.act({ 'payroll_run.update': [{ target, set: { state: 'PAID' } }] })
		),
		Effect.andThen(t.run_due())
	);
const bonusOffCycle = (t: Kit, period: string) =>
	Effect.gen(function* () {
		const admin = yield* t.as(t.admin);
		yield* admin.act({
			'adhoc_catalog_entry.create': [
				{
					entity_id: ENTITY,
					employment_id: FIRST,
					catalog_code: 'BONUS',
					description: 'Off-cycle bonus',
					quantity: '200',
					incurred_on: PlainDate.unsafe(`${period}-15`)
				}
			]
		});
		const adhoc = (yield* storedQuery(t, {
			adhoc_catalog_entry: { limit: 10 }
		})).adhoc_catalog_entry.rows.at(-1);
		assert.ok(adhoc !== undefined);
		yield* admin.act({
			'payroll_run.create': [{ entity_id: ENTITY, period, kind: 'OFF_CYCLE', adhoc: [adhoc] }]
		});
		yield* t.run_due();
	});

describe('deleting a run', () => {
	it.live('a run a later one counted is refused, and newest first clears both', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			yield* run(t, ENTITY, '2026-01');
			yield* bonusOffCycle(t, '2026-02');
			const [january, off] = yield* runs(t);
			assert.ok(january !== undefined && off !== undefined);
			const held = yield* ytdNet(t);
			assert.equal(
				keyOf(yield* Effect.flip(drop(t, january.id))),
				'errors.payroll_run_counted_later'
			);
			assert.deepEqual(yield* ytdNet(t), held);
			yield* drop(t, off.id);
			yield* t.run_due();
			yield* drop(t, january.id);
			yield* t.run_due();
			assert.equal((yield* runs(t)).length, 0);
			assert.deepEqual(yield* ytdNet(t), [0]);
		}).pipe(Effect.provide(workspace({ seed: base(), now: '2026-03-20T02:00:00.000Z' })))
	);

	it.live('both at once is the same as newest first', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			yield* run(t, ENTITY, '2026-01');
			yield* bonusOffCycle(t, '2026-02');
			yield* (yield* t.as(t.admin)).act({
				'payroll_run.delete': (yield* runs(t)).map((target) => ({ target }))
			});
			yield* t.run_due();
			assert.deepEqual(yield* ytdNet(t), [0]);
		}).pipe(Effect.provide(workspace({ seed: base(), now: '2026-03-20T02:00:00.000Z' })))
	);

	it.live('a paid later run keeps the earlier one, and is itself locked', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			yield* run(t, ENTITY, '2026-01');
			const [firstRun] = yield* runs(t);
			assert.ok(firstRun !== undefined);
			yield* payRun(t, firstRun.id);
			yield* run(t, ENTITY, '2026-02');
			const [january, february] = yield* runs(t);
			assert.ok(january !== undefined && february !== undefined);
			yield* payRun(t, february.id);
			// A direct admin create for a different person cannot extend the paid run.
			const admin = yield* t.as(t.admin);
			const before = (yield* storedQuery(t, { payslip: { limit: 50 } })).payslip.rows;
			const appended = yield* Effect.flip(
				admin.act({
					'payslip.create': [
						{
							payroll_run_id: february.id,
							employee_id: idOf('employee_profile', uuid(904)),
							employment_id: SECOND,
							entity_id: ENTITY,
							net_pay: '1',
							total_deductions: '0'
						}
					]
				})
			);
			assert.equal(keyOf(appended), 'errors.payslip_paid_run');
			assert.deepEqual((yield* storedQuery(t, { payslip: { limit: 50 } })).payslip.rows, before);
			assert.match(
				String(yield* Effect.flip(drop(t, february.id))),
				/This record is locked and cannot be changed/
			);
			assert.equal(
				keyOf(yield* Effect.flip(drop(t, january.id))),
				'errors.payroll_run_counted_later'
			);
		}).pipe(
			Effect.provide(
				workspace({
					seed: {
						...twoPeople(),
						employment:
							twoPeople().employment?.map((row) =>
								row.id === SECOND
									? { ...row, effective_range: { from: '2026-03-01', to: null } }
									: row
							) ?? []
					},
					now: '2026-03-20T02:00:00.000Z'
				})
			)
		)
	);

	it.live(
		'a new on-cycle run is refused while an earlier on-cycle run of the group is unpaid, and paying a later off-cycle run while an earlier on-cycle run is unpaid is refused',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				yield* run(t, ENTITY, '2026-01');
				assert.equal(
					keyOf(yield* Effect.flip(run(t, ENTITY, '2026-02'))),
					'errors.payroll_run_prior_unpaid'
				);
				yield* bonusOffCycle(t, '2026-02');
				const [, off] = yield* runs(t);
				assert.ok(off !== undefined);
				assert.equal(
					keyOf(yield* Effect.flip(payRun(t, off.id))),
					'errors.payroll_run_pay_prior_first'
				);
			}).pipe(Effect.provide(workspace({ seed: base(), now: '2026-03-20T02:00:00.000Z' })))
	);

	it.live('a later off-cycle run for someone else counted nothing, so it blocks nothing', () => {
		const seed = twoPeople();
		const entryFor = (t: Kit, employment: string, incurred: string) =>
			t.as(t.admin).pipe(
				Effect.flatMap((caller) =>
					caller.act({
						'adhoc_catalog_entry.create': [
							{
								entity_id: ENTITY,
								employment_id: idOf('employment', employment),
								catalog_code: 'BONUS',
								description: 'Bonus',
								quantity: '500',
								incurred_on: PlainDate.unsafe(incurred)
							}
						]
					})
				)
			);
		const offCycle = (t: Kit, entry: string) =>
			Effect.all([
				t.as(t.admin),
				current(t, 'adhoc_catalog_entry', idOf('adhoc_catalog_entry', entry))
			])
				.pipe(
					Effect.flatMap(([caller, adhoc]) =>
						caller.act({
							'payroll_run.create': [
								{
									entity_id: ENTITY,
									period: '2026-02',
									kind: 'OFF_CYCLE',
									adhoc: [adhoc]
								}
							]
						})
					)
				)
				.pipe(Effect.andThen(t.run_due()));
		return Effect.gen(function* () {
			const t = yield* TestWorkspace;
			yield* entryFor(t, FIRST, '2026-02-10');
			yield* entryFor(t, SECOND, '2026-02-11');
			const entries = (yield* storedQuery(t, { adhoc_catalog_entry: { limit: 2 } }))
				.adhoc_catalog_entry.rows;
			const of = (who: string) => entries.find((row) => row.employment_id === who)?.id;
			yield* offCycle(t, String(of(FIRST)));
			yield* offCycle(t, String(of(SECOND)));
			const [one, two] = (yield* runs(t)).sort((a, b) => a.run_number - b.run_number);
			assert.ok(one !== undefined && two !== undefined);
			yield* drop(t, one.id);
			yield* t.run_due();
			assert.equal((yield* runs(t)).length, 1);
		}).pipe(Effect.provide(workspace({ seed, now: '2026-02-20T02:00:00.000Z' })));
	});

	it.live('a person who moved: the sister company’s later run blocks the first', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			yield* run(t, ENTITY, '2026-02');
			yield* run(t, OTHER, '2026-03');
			const [first, second] = yield* runs(t);
			assert.ok(first !== undefined && second !== undefined);
			assert.equal(
				keyOf(yield* Effect.flip(drop(t, first.id))),
				'errors.payroll_run_counted_later'
			);
			yield* drop(t, second.id);
			yield* t.run_due();
			yield* drop(t, first.id);
			yield* t.run_due();
			assert.deepEqual(yield* ytdNet(t), [0]);
		}).pipe(Effect.provide(workspace({ seed: moved(), now: '2026-03-20T02:00:00.000Z' })))
	);

	it.live('a delete before the balance took the run leaves the balance alone', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			yield* (yield* t.as(t.admin)).act({
				'payroll_run.create': [{ entity_id: ENTITY, period: '2026-02', kind: 'ON_CYCLE' }]
			});
			const [only] = yield* runs(t);
			assert.ok(only !== undefined);
			yield* drop(t, only.id);
			yield* t.run_due();
			assert.deepEqual(yield* ytdNet(t), [0]);
		}).pipe(Effect.provide(workspace({ seed: base(), now: '2026-03-20T02:00:00.000Z' })))
	);
});

describe('a run posts in its own write', () => {
	const enter = (t: Kit, period: string) =>
		t
			.as(t.admin)
			.pipe(
				Effect.flatMap((caller) =>
					caller.act({ 'payroll_run.create': [{ entity_id: ENTITY, period, kind: 'ON_CYCLE' }] })
				)
			);
	it.live('so the next run enters at once once paid', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			yield* enter(t, '2026-01');
			const [only] = yield* runs(t);
			assert.ok(only !== undefined);
			assert.ok((yield* ledgerRows(t)).some((row) => row.source === `payroll_run:${only.id}`));
			yield* payRun(t, only.id);
			yield* enter(t, '2026-02');
			assert.equal((yield* runs(t)).length, 2);
		}).pipe(Effect.provide(workspace({ seed: base(), now: '2026-03-20T02:00:00.000Z' })))
	);
	it.live('so it is paid at once', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			yield* enter(t, '2026-01');
			const [only] = yield* runs(t);
			assert.ok(only !== undefined);
			yield* (yield* t.as(t.admin)).act({
				'payroll_run.update': [{ target: only, set: { state: 'PAID' } }]
			});
			assert.equal((yield* runs(t))[0]?.state, 'PAID');
		}).pipe(Effect.provide(workspace({ seed: base(), now: '2026-03-20T02:00:00.000Z' })))
	);
	it.live('its pay date is the day its schedule pays, whatever the writer types', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			yield* (yield* t.as(t.admin)).act({
				'payroll_run.create': [
					{
						entity_id: ENTITY,
						period: '2026-01',
						kind: 'ON_CYCLE',
						pay_date: PlainDate.make('2026-01-02')
					}
				]
			});
			yield* t.run_due();
			const [only] = yield* runs(t);
			const schedule = base().pay_group?.[0]?.payment_schedule;
			assert.ok(isJsonObject(schedule));
			assert.equal(String(only?.pay_date), String(payDateOf(schedule, '2026-01')));
			assert.notEqual(String(only?.pay_date), '2026-01-02');
		}).pipe(Effect.provide(workspace({ seed: base(), now: '2026-03-20T02:00:00.000Z' })))
	);
	it.live('a posted payslip names its run, and a sync posts it no more', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			yield* run(t, ENTITY, '2026-01');
			const [only] = yield* runs(t);
			const rows = yield* ledgerRows(t);
			assert.ok(rows.length > 0);
			assert.ok(rows.every((row) => row.source === `payroll_run:${only?.id}`));
			yield* (yield* t.as(t.admin)).run('ledger', {}, JobResult);
			yield* t.run_due();
			assert.equal(
				(yield* ledgerRows(t)).filter((row) => row.source === `payroll_run:${only?.id}`).length,
				rows.length
			);
		}).pipe(Effect.provide(workspace({ seed: base(), now: '2026-03-20T02:00:00.000Z' })))
	);
});

describe('order of cycles', () => {
	it.live('a skipped cycle cannot run behind a later one', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			yield* run(t, ENTITY, '2026-02');
			assert.match(
				String(yield* Effect.flip(run(t, ENTITY, '2026-01'))),
				/2026-02 has already run/
			);
			assert.match(
				String(yield* Effect.flip(run(t, ENTITY, '2026-02'))),
				/already has this payroll_run/
			);
			assert.equal((yield* runs(t)).length, 1);
		}).pipe(Effect.provide(workspace({ seed: base(), now: '2026-03-20T02:00:00.000Z' })))
	);

	it.live('a deleted latest cycle frees its period for a rerun at the same figures', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			yield* run(t, ENTITY, '2026-01');
			const [firstRun] = yield* runs(t);
			assert.ok(firstRun !== undefined);
			yield* payRun(t, firstRun.id);
			yield* run(t, ENTITY, '2026-02');
			const [held] = yield* ytdNet(t);
			const [, february] = yield* runs(t);
			assert.ok(february !== undefined);
			yield* drop(t, february.id);
			yield* t.run_due();
			yield* run(t, ENTITY, '2026-02');
			assert.deepEqual(yield* ytdNet(t), [held]);
		}).pipe(Effect.provide(workspace({ seed: base(), now: '2026-03-20T02:00:00.000Z' })))
	);
});

describe('what an off-cycle run may name', () => {
	const seed = base();
	const adhoc = (code: string, quantity: number, entity: string = ENTITY) => ({
		entity_id: idOf('entity', entity),
		employment_id: FIRST,
		catalog_code: code,
		description: code,
		quantity: String(quantity),
		incurred_on: PlainDate.make('2026-02-10')
	});
	/** An off-cycle run paying these entries, each named at the revision it was read. */
	const offCycleOf = (
		t: Kit,
		adhoc: readonly { readonly id: Id<'adhoc_catalog_entry'>; readonly revision: number }[]
	) =>
		t
			.as(t.admin)
			.pipe(
				Effect.flatMap((caller) =>
					caller.act({
						'payroll_run.create': [
							{
								entity_id: ENTITY,
								period: '2026-02',
								kind: 'OFF_CYCLE',
								adhoc
							}
						]
					})
				)
			)
			.pipe(Effect.andThen(t.run_due()));
	const offCycle = (t: Kit, ids: readonly string[]) =>
		Effect.forEach(ids, (id) =>
			current(t, 'adhoc_catalog_entry', idOf('adhoc_catalog_entry', id))
		).pipe(Effect.flatMap((adhoc) => offCycleOf(t, adhoc)));
	const paidOn = (t: Kit) =>
		storedQuery(t, { payslip: { limit: 10 } }).pipe(Effect.map((got) => got.payslip.rows));

	it.live('an entry a run already paid is not paid twice', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			yield* (yield* t.as(t.admin)).act({ 'adhoc_catalog_entry.create': [adhoc('BONUS', 500)] });
			const entry = (yield* storedQuery(t, { adhoc_catalog_entry: { limit: 1 } }))
				.adhoc_catalog_entry.rows[0];
			assert.ok(entry !== undefined);
			yield* offCycle(t, [entry.id]);
			assert.match(String(yield* Effect.flip(offCycle(t, [entry.id]))), /already attached/);
			const slips = yield* paidOn(t);
			const paid = slips.flatMap((slip) => lines(slip).filter((line) => line.code === 'BONUS'));
			assert.equal(paid.length, 1);
		}).pipe(Effect.provide(workspace({ seed, now: '2026-02-20T02:00:00.000Z' })))
	);

	it.live('a recurring item is refused, not paid', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;

			yield* (yield* t.as(t.admin)).act({
				'adhoc_catalog_entry.create': [adhoc('BONUS', 100)]
			});
			const entry = (yield* storedQuery(t, { adhoc_catalog_entry: { limit: 1 } }))
				.adhoc_catalog_entry.rows[0];
			assert.ok(entry !== undefined);
			// refused whole: a run that sealed the entry without paying it would keep it from the on-cycle run for good
			assert.match(String(yield* Effect.flip(offCycle(t, [entry.id]))), /on-cycle/i);
			assert.equal((yield* paidOn(t)).length, 0);
			const [held] = (yield* storedQuery(t, { adhoc_catalog_entry: { limit: 1 } }))
				.adhoc_catalog_entry.rows;
			assert.equal(held?.payroll_run_id ?? null, null);
		}).pipe(
			Effect.provide(
				workspace({
					seed: lawWith(seed, { adhoc_catalog: { BONUS: { off_cycle_eligible: false } } }),
					now: '2026-02-20T02:00:00.000Z'
				})
			)
		)
	);

	it.live('an unknown entry is refused, not an empty run', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			// an id no record has: the run names it at a revision of its own
			const unknown = { id: idOf('adhoc_catalog_entry', uuid(999)), revision: 1 };
			assert.match(String(yield* Effect.flip(offCycleOf(t, [unknown]))), /does not exist/);
			assert.equal((yield* runs(t)).length, 0);
		}).pipe(Effect.provide(workspace({ seed, now: '2026-02-20T02:00:00.000Z' })))
	);
});
