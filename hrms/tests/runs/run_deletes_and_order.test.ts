// What a run may and may not do to the runs around it: every case goes through `payroll_run` and reads what it left.
import assert from 'node:assert/strict';
import { describe, it } from '@effect/vitest';
import { PlainDate, type Id } from '@norbital-ai/fuselage';
import { TestWorkspace, type Kit } from '@norbital-ai/fuselage-cli/test';
import { Effect, Schema } from 'effect';
import { isJsonObject } from '../../src/lib/foundation.ts';
import { payDateOf } from '../../src/data/model/payroll_run/service/pay_cycle.ts';
import { PayslipBreakdown } from '../../src/data/model/payroll_run/service/payslip_breakdown.ts';
import { idOf } from '../../src/lib/reads.ts';
import {
	ENTITY,
	lawWith,
	pack,
	uuid,
	workspace,
	storedQuery,
	keyOf,
	current,
	packTerms,
	refusal,
	withSecond
} from '../kit.ts';
import { closed, dropped, pay, run, settled, slip, stateOf } from '../pay_kit.ts';

const SECOND = idOf('employment', uuid(906));
const FIRST = idOf('employment', uuid(6));

const base = () =>
	pack(
		'MY',
		'Asia/Kuala_Lumpur',
		{ ...packTerms(2800, 'MANUAL_LABOUR'), normal_hours_per_week: 48, normal_days_per_week: 6 },
		{},
		[],
		[]
	);
/** A second person in the same entity. */
const twoPeople = () => withSecond(base());

const runs = (t: Kit) =>
	storedQuery(t, { payroll_run: { limit: 100 } }).pipe(
		Effect.map((got) => [...got.payroll_run.rows].sort((a, b) => a.period.localeCompare(b.period)))
	);
const drop = (t: Kit, id: string) =>
	Effect.all([t.as(t.admin), current(t, 'payroll_run', idOf('payroll_run', id))]).pipe(
		Effect.flatMap(([caller, target]) => caller.act({ 'payroll_run.delete': [{ target }] }))
	);
const lines = (slip: { readonly breakdown: unknown } | undefined) =>
	Schema.decodeUnknownSync(PayslipBreakdown)(slip?.breakdown).lines;

/** An off-cycle run of a bonus, worked out; answers the bonus's id. */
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
		yield* settled(t);
		return adhoc.id;
	});

describe('deleting a run', () => {
	const left = (t: Kit, bonus: Id<'adhoc_catalog_entry'>) =>
		Effect.gen(function* () {
			const { payslip } = yield* storedQuery(t, { payslip: { limit: 10 } });
			const { adhoc_catalog_entry } = yield* storedQuery(t, {
				adhoc_catalog_entry: { where: { id: { eq: bonus } }, limit: 1 }
			});
			return {
				runs: (yield* runs(t)).map(({ period }) => period),
				payslips: payslip.rows.map(({ period }) => period),
				named: adhoc_catalog_entry.rows[0]?.payroll_run_id != null
			};
		});
	it.live('drafts go in any order, each with its payslips and what it named', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			const january = yield* run(t, '2026-01');
			const bonus = yield* bonusOffCycle(t, '2026-02');
			yield* dropped(t, january);
			assert.deepEqual(yield* left(t, bonus), {
				runs: ['2026-02'],
				payslips: ['2026-02'],
				named: true
			});
			const [off] = yield* runs(t);
			assert.ok(off !== undefined);
			yield* dropped(t, off);
			assert.deepEqual(yield* left(t, bonus), { runs: [], payslips: [], named: false });
		}).pipe(Effect.provide(workspace({ seed: base(), now: '2026-03-20T02:00:00.000Z' })))
	);

	it.live('both at once is the same', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			yield* run(t, '2026-01');
			const bonus = yield* bonusOffCycle(t, '2026-02');
			yield* (yield* t.as(t.admin)).act({
				'payroll_run.delete': (yield* runs(t)).map((target) => ({ target }))
			});
			yield* settled(t);
			assert.deepEqual(yield* left(t, bonus), { runs: [], payslips: [], named: false });
		}).pipe(Effect.provide(workspace({ seed: base(), now: '2026-03-20T02:00:00.000Z' })))
	);

	it.live('a closed run is locked: it is not deleted, and takes no other payslip', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			const january = yield* pay(t, '2026-01');
			const february = yield* pay(t, '2026-02');
			// not even the administrator extends a closed run by someone it did not pay
			const admin = yield* t.as(t.admin);
			const before = (yield* storedQuery(t, { payslip: { limit: 50 } })).payslip.rows;
			const appended = yield* refusal(
				admin.act({
					'payroll_run.update': [
						{
							target: yield* current(t, 'payroll_run', february.id),
							set: {
								payslips: {
									create: [
										{
											employee_id: idOf('employee_profile', uuid(904)),
											employment_id: SECOND,
											entity_id: ENTITY,
											net_pay: '1',
											total_deductions: '0'
										}
									]
								}
							}
						}
					]
				})
			);
			assert.equal(appended.code, 'locked');
			assert.deepEqual((yield* storedQuery(t, { payslip: { limit: 50 } })).payslip.rows, before);
			for (const { id } of [january, february])
				assert.match(
					String(yield* Effect.flip(drop(t, id))),
					/This record is locked and cannot be changed/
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
		'the next month is drafted before this one is closed, and months close oldest first',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				const january = yield* run(t, '2026-01');
				const february = yield* run(t, '2026-02');
				assert.equal(yield* stateOf(t, february), 'DRAFT');
				assert.equal(
					keyOf(yield* Effect.flip(closed(t, february))),
					'errors.payroll_run_pay_prior_first'
				);
				yield* closed(t, january);
				yield* closed(t, february);
				assert.deepEqual(
					(yield* runs(t)).map(({ state }) => state),
					['CLOSED', 'CLOSED']
				);
			}).pipe(Effect.provide(workspace({ seed: base(), now: '2026-03-20T02:00:00.000Z' })))
	);
});

describe('closing a run', () => {
	const close = (t: Kit, ...ids: readonly Id<'payroll_run'>[]) =>
		Effect.gen(function* () {
			const targets = yield* Effect.forEach(ids, (id) => current(t, 'payroll_run', id));
			yield* (yield* t.as(t.admin)).act({
				'payroll_run.update': targets.map((target) => ({
					target,
					set: { state: 'CLOSED' as const }
				}))
			});
		});
	it.live('one still being worked out cannot be closed', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			yield* (yield* t.as(t.admin)).act({
				'payroll_run.create': [{ entity_id: ENTITY, period: '2026-01', kind: 'ON_CYCLE' }]
			});
			const [only] = yield* runs(t);
			assert.ok(only !== undefined);
			assert.equal(only.state, 'PREPARING');
			assert.match(String(yield* Effect.flip(close(t, only.id))), /cannot move/);
			yield* settled(t);
			yield* close(t, only.id);
			assert.equal((yield* runs(t))[0]?.state, 'CLOSED');
		}).pipe(Effect.provide(workspace({ seed: base(), now: '2026-03-20T02:00:00.000Z' })))
	);
	it.live('two that pay one person close one after the other, each counting the last', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			const january = yield* run(t, '2026-01');
			yield* bonusOffCycle(t, '2026-01');
			const off = (yield* runs(t)).find(({ kind }) => kind === 'OFF_CYCLE');
			assert.ok(off !== undefined);
			const again = 'errors.payroll_run_worked_out_again';
			assert.equal(keyOf(yield* Effect.flip(close(t, january.id, off.id))), again);
			t.clock.advance('10s');
			yield* close(t, off.id);
			assert.equal(keyOf(yield* Effect.flip(close(t, january.id))), again);
			// the bonus is in January's pay by its date: the run pays the month less what was paid of it
			yield* closed(t, january);
			const { payslip } = yield* storedQuery(t, { payslip: { limit: 10 } });
			const paid = payslip.rows.flatMap((row) =>
				lines(row)
					.filter((line) => line.code === 'BONUS')
					.map((line) => (line.direction === 'DEDUCT' ? -line.amount : line.amount))
			);
			assert.equal(
				paid.reduce((sum, amount) => sum + amount, 0),
				200
			);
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
			const [only] = yield* runs(t);
			const schedule = base().pay_group?.[0]?.payment_schedule;
			assert.ok(isJsonObject(schedule));
			assert.equal(String(only?.pay_date), String(payDateOf(schedule, '2026-01')));
			assert.notEqual(String(only?.pay_date), '2026-01-02');
		}).pipe(Effect.provide(workspace({ seed: base(), now: '2026-03-20T02:00:00.000Z' })))
	);
});

describe('order of cycles', () => {
	it.live('a skipped cycle cannot run behind a closed one', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			yield* pay(t, '2026-02');
			assert.match(String(yield* Effect.flip(run(t, '2026-01'))), /2026-02 is closed/);
			assert.match(String(yield* Effect.flip(run(t, '2026-02'))), /already has this payroll_run/);
			assert.equal((yield* runs(t)).length, 1);
		}).pipe(Effect.provide(workspace({ seed: base(), now: '2026-03-20T02:00:00.000Z' })))
	);

	it.live('a deleted latest cycle frees its period for a rerun at the same figures', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			yield* pay(t, '2026-01');
			const february = yield* run(t, '2026-02');
			const held = yield* slip(t, '2026-02');
			yield* dropped(t, february);
			yield* run(t, '2026-02');
			assert.deepEqual(yield* slip(t, '2026-02'), held);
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
			.pipe(Effect.andThen(settled(t)));
	const offCycle = (t: Kit, ids: readonly string[]) =>
		Effect.forEach(ids, (id) =>
			current(t, 'adhoc_catalog_entry', idOf('adhoc_catalog_entry', id))
		).pipe(Effect.flatMap((adhoc) => offCycleOf(t, adhoc)));
	const paidOn = (t: Kit) =>
		storedQuery(t, { payslip: { limit: 10 } }).pipe(Effect.map((got) => got.payslip.rows));

	it.live('an entry a run names already is not paid twice', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			yield* (yield* t.as(t.admin)).act({ 'adhoc_catalog_entry.create': [adhoc('BONUS', 500)] });
			const entry = (yield* storedQuery(t, { adhoc_catalog_entry: { limit: 1 } }))
				.adhoc_catalog_entry.rows[0];
			assert.ok(entry !== undefined);
			yield* offCycle(t, [entry.id]);
			assert.equal(
				keyOf(yield* Effect.flip(offCycle(t, [entry.id]))),
				'errors.payroll_run_choose_pays'
			);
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
			// refused whole: a run that named the entry without paying it would show it as paid
			assert.equal(
				keyOf(yield* Effect.flip(offCycle(t, [entry.id]))),
				'errors.payroll_run_on_cycle_only'
			);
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
