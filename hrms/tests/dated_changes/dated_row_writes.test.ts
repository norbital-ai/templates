// What a write to a person's stints and dated rows is checked for, and what it does under a run: two stints of one
// person never overlap; a terms or parameters row is dated the first of a month or the stint's first day and leaves an
// employment that holds what one needs; a first day moves with its rows; a stint without a payslip is deleted; a draft
// follows its people, and the next run puts a closed month right; and a move to another jurisdiction settles the old
// leave and opens the new scope. Test rule sets are only the fixture: every expected figure is one the test wrote or the
// system itself produced.
import assert from 'node:assert/strict';
import { describe, it } from '@effect/vitest';
import { PlainDate, type Id, type Zone } from '@norbital-ai/fuselage';
import { TestWorkspace, type Kit } from '@norbital-ai/fuselage-cli/test';
import { Effect, Schema } from 'effect';
import { verify } from '../integrity_oracle.ts';
import { PayslipBreakdown } from '../../src/data/model/payroll_run/service/payslip_breakdown.ts';
import { idOf } from '../../src/lib/reads.ts';
import { carriedFor, closed, dropped, pay, run, settled } from '../pay_kit.ts';
import {
	EMPLOYMENT,
	ENTITY,
	PAY_GROUP,
	REST,
	TERMS,
	WORK,
	accountsIn,
	current,
	lawWith,
	pack,
	refusal,
	syncAll,
	uuid,
	workspace,
	agreedTerms,
	storedReader
} from '../kit.ts';

const NOW = '2026-03-20T02:00:00.000Z';
const RATE = 2800;
const RAISED = 3200;
const AGREED = agreedTerms(RATE, 'MANUAL_LABOUR');
const FIRST = idOf('employment', EMPLOYMENT);
const NEXT = idOf('employment', uuid(907));
const FIRST_TERMS = idOf('contract_terms', TERMS);
const OTHER = idOf('entity', uuid(900));
const OTHER_GROUP = idOf('pay_group', uuid(908));
const PATTERN = idOf('shift_pattern', uuid(909));
const PROFILE = idOf('employee_profile', uuid(4));

const base = () =>
	pack('MY', 'Asia/Kuala_Lumpur', { ...AGREED, residency_status: 'CITIZEN' }, {}, [], []);
type Seed = ReturnType<typeof base>;
const groupOf = (seed: Seed) => seed.pay_group?.[0] ?? {};

/** A second company under the law `code` in the time zone `zone`, with its own payroll and no dated value set. */
const withCompany = (seed: Seed, code: string, zone: string): Seed => ({
	...seed,
	entity: [
		...(seed.entity ?? []),
		{ id: OTHER, code: 'E2', name: 'Other', settings_code: code, time_zone: zone }
	],
	entity_change: [
		...(seed.entity_change ?? []),
		{ id: uuid(902), entity_id: OTHER, effective_from: '2025-01-01' }
	],
	pay_group: [...(seed.pay_group ?? []), { ...groupOf(seed), id: OTHER_GROUP, entity_id: OTHER }]
});

const runs = (t: Kit) =>
	t.stored_query
		.payroll_run({ name: 'row', limit: 100 })
		.pipe(Effect.map((got) => [...got.rows].sort((a, b) => a.period.localeCompare(b.period))));
const runOf = (t: Kit, period: string, entity: Id<'entity'> = ENTITY) =>
	runs(t).pipe(
		Effect.map((rows) => {
			const ran = rows.find((row) => row.period === period && row.entity_id === entity);
			assert.ok(ran !== undefined, `${period} did not run`);
			return ran;
		})
	);
/** The payslips of a period's run. */
const slipsOf = (t: Kit, period: string, entity: Id<'entity'> = ENTITY) =>
	Effect.gen(function* () {
		const ran = yield* runOf(t, period, entity);
		const payslip = yield* t.stored_query.payslip({ name: 'row', limit: 100 });
		return payslip.rows.filter((slip) => slip.payroll_run_id === ran.id);
	});
const breakdown = (slip: { readonly breakdown: unknown } | undefined) =>
	Schema.decodeUnknownSync(PayslipBreakdown)(slip?.breakdown);
/** What a payslip came to at a checkpoint. */
const reached = (slip: { readonly breakdown: unknown } | undefined, code: string) =>
	breakdown(slip).checkpoints.find((point) => point.code === code)?.value;
/** The contract salary a payslip opened with. */
const basicOf = (slip: { readonly breakdown: unknown } | undefined) => reached(slip, 'BASIC');
const failures = (t: Kit) =>
	t.stored_query
		.obligation({ name: 'row', limit: 500 })
		.pipe(
			Effect.map((obligation) =>
				obligation.rows.map((row) => row.title).filter((title) => /failed/i.test(title))
			)
		);

const stints = (t: Kit) =>
	t.stored_query
		.employment({ name: 'row', limit: 100 })
		.pipe(Effect.map((employment) => employment.rows));
type Stint = Effect.Success<ReturnType<typeof stints>>[number];
/** The person's open stint. */
const openOf = (t: Kit) =>
	stints(t).pipe(
		Effect.map((rows) => {
			const held = rows.find(
				(row) => row.employee_id === PROFILE && row.effective_range.to === null
			);
			assert.ok(held !== undefined, 'No open stint');
			return held;
		})
	);
const termsRows = (t: Kit) =>
	t.stored_query
		.contract_terms({ name: 'row', limit: 100 })
		.pipe(Effect.map((contract_terms) => contract_terms.rows));
/**
 * A new stint of the person from `from`, with the same company or another: its first terms and statutory parameters
 * on its first day, in the one write a hire, a rehire and a transfer are.
 */
const hire = (
	t: Kit,
	from: string,
	entity: Id<'entity'> = ENTITY,
	set: {
		readonly agreed?: Partial<typeof AGREED>;
		readonly parameters?: Readonly<Record<string, string>>;
		readonly service?: string;
	} = {}
) =>
	Effect.gen(function* () {
		const before = new Set((yield* stints(t)).map((row) => row.id));
		yield* (yield* t.as(t.admin)).create.employment([
			{
				employee_id: PROFILE,
				entity_id: entity,
				employee_number: 'W1',
				effective_range: { from: PlainDate.unsafe(from), to: null },
				...(set.service === undefined ? {} : { service_started_on: PlainDate.unsafe(set.service) }),
				terms: [
					{
						effective_from: PlainDate.unsafe(from),
						engagement: 'EMPLOYEE',
						pay_group_id: entity === OTHER ? OTHER_GROUP : idOf('pay_group', PAY_GROUP),
						...(set.agreed ?? AGREED)
					}
				],
				parameters: [
					{
						effective_from: PlainDate.unsafe(from),
						parameters: {
							residency_status: 'CITIZEN',
							marital_status: 'SINGLE',
							...set.parameters
						}
					}
				]
			}
		]);
		const made = (yield* stints(t)).find((row) => !before.has(row.id));
		assert.ok(made !== undefined, 'No new stint');
		return made.id;
	});
const end = (t: Kit, held: Stint, to: string) =>
	t.as(t.admin).pipe(
		Effect.flatMap((caller) =>
			caller.update.employment([
				{
					target: held,
					set: {
						effective_range: { from: held.effective_range.from, to: PlainDate.unsafe(to) },
						ending: {
							kind: 'exit',
							ground: 'RESIGNATION',
							encash_leave: true,
							reason: 'Replaced'
						}
					}
				}
			])
		)
	);
/** What a terms row of these tests may hold. */
type Change = {
	readonly rate?: { readonly amount: number; readonly unit: 'MONTHLY' };
	readonly normal_hours_per_day?: number;
	readonly work_region?: string;
	readonly pay_group_id?: Id<'pay_group'>;
	readonly shift_pattern_id?: Id<'shift_pattern'>;
};
const RAISE: Change = { rate: { amount: RAISED, unit: 'MONTHLY' } };
/** A terms row for the first stint from `from`, holding only what it changes. */
const dated = (t: Kit, from: string, change: Change) =>
	t
		.as(t.admin)
		.pipe(
			Effect.flatMap((caller) =>
				caller.create.contract_terms([
					{ employment_id: FIRST, effective_from: PlainDate.unsafe(from), ...change }
				])
			)
		);
/** A raise from the first of a month: one terms row holding the new rate. */
const raise = (t: Kit, from: string) => dated(t, from, RAISE).pipe(Effect.andThen(t.run_due()));

describe('the stints of one person', () => {
	it.live('never overlap: a new one waits until the open one has its last day', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			const held = yield* openOf(t);
			assert.match(String(yield* Effect.flip(hire(t, '2026-04-01'))), /overlaps another record/);
			assert.deepEqual(
				(yield* stints(t)).map((row) => row.id),
				[FIRST]
			);
			// the way out: the earlier one gets its last day
			yield* end(t, held, '2026-03-31');
			const next = yield* hire(t, '2026-04-01');
			assert.deepEqual((yield* stints(t)).map((row) => row.id).sort(), [FIRST, next].sort());
		}).pipe(Effect.provide(workspace({ seed: base(), now: NOW })))
	);

	it.live('the overlap is the person’s: an open stint blocks one with a sister company too', () => {
		const seed = base();
		return Effect.gen(function* () {
			const t = yield* TestWorkspace;
			const held = yield* openOf(t);
			assert.match(
				String(yield* Effect.flip(hire(t, '2026-04-01', OTHER))),
				/overlaps another record/
			);
			yield* end(t, held, '2026-03-31');
			yield* hire(t, '2026-04-01', OTHER);
			assert.equal((yield* openOf(t)).entity_id, OTHER);
		}).pipe(
			Effect.provide(workspace({ seed: withCompany(seed, 'MY', 'Asia/Kuala_Lumpur'), now: NOW }))
		);
	});

	it.live('refuses service that starts after the stint that records it', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			yield* end(t, yield* openOf(t), '2026-01-31');
			const refused = yield* refusal(hire(t, '2026-02-01', ENTITY, { service: '2026-02-02' }));
			assert.equal(refused.key, 'errors.employment_service_after_start');
		}).pipe(Effect.provide(workspace({ seed: base(), now: NOW })))
	);

	it.live('a first day moves with the rows dated on it, in one save', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			const admin = yield* t.as(t.admin);
			// a first day moved past a later terms row would leave that row before the stint
			yield* dated(t, '2026-02-01', RAISE);
			const past = yield* refusal(
				admin.update.employment([
					{
						target: yield* current(t.stored_query.employment, FIRST),
						set: { effective_range: { from: PlainDate.make('2026-02-10'), to: null } }
					}
				])
			);
			assert.equal(past.key, 'errors.employment_change_date');
			yield* admin.update.employment([
				{
					target: yield* current(t.stored_query.employment, FIRST),
					set: { effective_range: { from: PlainDate.make('2025-02-10'), to: null } }
				}
			]);
			const stored = yield* Effect.all(
				{
					employment: t.stored_query.employment({ name: 'row', limit: 10 }),
					contract_terms: t.stored_query.contract_terms({
						name: 'row',
						where: { id: { eq: FIRST_TERMS } },
						limit: 10
					}),
					statutory_parameters: t.stored_query.statutory_parameters({ name: 'row', limit: 10 })
				},
				{ concurrency: 'unbounded' }
			);
			assert.deepEqual(
				[
					...stored.employment.rows.map((row) => row.effective_range.from),
					...stored.contract_terms.rows.map((row) => row.effective_from),
					...stored.statutory_parameters.rows.map((row) => row.effective_from)
				].map(String),
				['2025-02-10', '2025-02-10', '2025-02-10']
			);
		}).pipe(Effect.provide(workspace({ seed: base(), now: NOW })))
	);

	it.live(
		'a first day moved back takes the person’s “true as of” with it, and the family dated on that day',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				const admin = yield* t.as(t.admin);
				yield* admin.create.dependant([
					{ employee_id: PROFILE, relation: 'SPOUSE', name: 'Spouse' },
					{
						employee_id: PROFILE,
						relation: 'CHILD',
						name: 'Born since',
						born_on: PlainDate.make('2025-06-10')
					},
					{
						employee_id: PROFILE,
						relation: 'CHILD',
						name: 'Expected',
						expected_on: PlainDate.make('2026-06-10')
					},
					{
						employee_id: PROFILE,
						relation: 'PARENT',
						name: 'Dated by HR',
						effective_range: { from: PlainDate.make('2025-09-01'), to: null }
					}
				]);
				const facts = Effect.gen(function* () {
					const { employee_profile, dependant } = yield* Effect.all(
						{
							employee_profile: t.stored_query.employee_profile({
								name: 'row',
								where: { id: { eq: PROFILE } },
								limit: 1
							}),
							dependant: t.stored_query.dependant({ name: 'row', limit: 10 })
						},
						{ concurrency: 'unbounded' }
					);
					return {
						person: employee_profile.rows[0]?.true_as_of,
						family: Object.fromEntries(
							dependant.rows.map((row) => [row.name, row.effective_range.from])
						)
					};
				});
				const family = {
					'Born since': '2025-06-10',
					Expected: '2026-03-20',
					'Dated by HR': '2025-09-01'
				};
				assert.deepEqual(yield* facts, {
					person: '2025-01-01',
					family: { ...family, Spouse: '2025-01-01' }
				});
				yield* admin.update.employment([
					{
						target: yield* current(t.stored_query.employment, FIRST),
						set: {
							effective_range: { from: PlainDate.make('2024-11-04'), to: null },
							service_started_on: PlainDate.make('2024-11-04')
						}
					}
				]);
				assert.deepEqual(yield* facts, {
					person: '2024-11-04',
					family: { ...family, Spouse: '2024-11-04' }
				});
			}).pipe(Effect.provide(workspace({ seed: base(), now: NOW })))
	);
});

describe('a dated row is checked when it is written', () => {
	it.live(
		'its date is the first of a month or the stint’s first day; a hire or an exit keeps its real date',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				const admin = yield* t.as(t.admin);
				const midMonth = yield* refusal(dated(t, '2026-02-16', RAISE));
				assert.equal(midMonth.key, 'errors.employment_change_date');
				const told = yield* refusal(
					admin.create.statutory_parameters([
						{
							employment_id: FIRST,
							effective_from: PlainDate.make('2026-02-16'),
							parameters: { marital_status: 'MARRIED' }
						}
					])
				);
				assert.equal(told.key, 'errors.employment_change_date');
				yield* end(t, yield* openOf(t), '2026-02-13');
				// nothing is agreed for a day after the last one
				const after = yield* refusal(dated(t, '2026-03-01', RAISE));
				assert.equal(after.key, 'errors.employment_change_date');
				// a rehire's first rows start on its first day, whatever the day
				yield* hire(t, '2026-02-16');
				assert.equal(String((yield* openOf(t)).effective_range.from), '2026-02-16');
			}).pipe(Effect.provide(workspace({ seed: base(), now: NOW })))
	);

	it.live('the rows of a stint hold between them what an employment needs', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			const cleared = yield* refusal(
				(yield* t.as(t.admin)).create.contract_terms([
					{
						employment_id: FIRST,
						effective_from: PlainDate.make('2026-04-01'),
						clears: ['engagement']
					}
				])
			);
			assert.equal(cleared.key, 'errors.contract_terms_required');
			yield* end(t, yield* openOf(t), '2026-03-31');
			const { normal_days_per_week: _days, ...short } = AGREED;
			const hired = yield* refusal(hire(t, '2026-04-01', ENTITY, { agreed: short }));
			assert.equal(hired.key, 'errors.contract_terms_required');
			assert.equal((yield* stints(t)).length, 1);
		}).pipe(Effect.provide(workspace({ seed: base(), now: NOW })))
	);

	it.live('its pay group is one of the stint’s own company', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			const refused = yield* refusal(dated(t, '2026-04-01', { pay_group_id: OTHER_GROUP }));
			assert.equal(refused.key, 'errors.contract_terms_pay_group_other_company');
		}).pipe(
			Effect.provide(workspace({ seed: withCompany(base(), 'MY', 'Asia/Kuala_Lumpur'), now: NOW }))
		)
	);

	it.live('no shift it schedules outlasts its normal day', () => {
		const seed = base();
		const week = Object.fromEntries(
			['MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY'].map((day) => [day, WORK])
		);
		// the pack's work shift is eight hours long
		const patterned: Seed = {
			...seed,
			shift_pattern: [
				{
					id: PATTERN,
					entity_id: ENTITY,
					code: 'WEEK',
					name: 'Week',
					effective_range: { from: '2025-01-01', to: null },
					pattern: { days: { ...week, SATURDAY: REST, SUNDAY: REST } }
				}
			]
		};
		return Effect.gen(function* () {
			const t = yield* TestWorkspace;
			const refused = yield* refusal(
				dated(t, '2026-04-01', { shift_pattern_id: PATTERN, normal_hours_per_day: 7.5 })
			);
			assert.equal(refused.key, 'errors.contract_terms_shift_overlong');
		}).pipe(Effect.provide(workspace({ seed: patterned, now: NOW })));
	});

	it.live('names only a work region its law declares', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			const refused = yield* refusal(dated(t, '2026-04-01', { work_region: 'NOWHERE' }));
			assert.equal(refused.key, 'errors.contract_terms_work_region');
			// a key the law declares on the row's date is taken
			yield* dated(t, '2026-04-01', { work_region: 'NORTH' });
		}).pipe(
			Effect.provide(
				workspace({ seed: lawWith(base(), { work_regions: { NORTH: 'North' } }), now: NOW })
			)
		)
	);
});

describe('a person under a run', () => {
	it.live('changes under a draft, and the draft follows: their raise, then their last day', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			yield* run(t, '2026-02');
			assert.equal(basicOf((yield* slipsOf(t, '2026-02'))[0]), RATE);
			yield* raise(t, '2026-02-01');
			yield* settled(t);
			const [raised] = yield* slipsOf(t, '2026-02');
			assert.equal(basicOf(raised), RAISED);
			assert.equal(reached(raised, 'PRORATED'), RAISED);
			yield* end(t, yield* openOf(t), '2026-02-13');
			yield* settled(t);
			const [slip, ...others] = yield* slipsOf(t, '2026-02');
			assert.deepEqual(others, []);
			assert.equal(slip?.employment_id, FIRST);
			// the days after the last are unpaid
			assert.ok((reached(slip, 'PRORATED') ?? RAISED) < RAISED);
		}).pipe(Effect.provide(workspace({ seed: base(), now: NOW })))
	);

	it.live(
		'once the run is closed the change is written over it: the payslip stands and the next run carries the difference',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				const ran = yield* pay(t, '2026-02');
				yield* raise(t, '2026-02-01');
				assert.match(
					String(yield* Effect.flip(dropped(t, ran))),
					/This record is locked and cannot be changed/
				);
				yield* run(t, '2026-03');
				const [february] = yield* slipsOf(t, '2026-02');
				const [march] = yield* slipsOf(t, '2026-03');
				assert.deepEqual(
					[february?.employment_id, basicOf(february)],
					[FIRST, RATE],
					'the closed payslip is not rewritten'
				);
				assert.deepEqual([march?.employment_id, basicOf(march)], [FIRST, RAISED]);
				assert.equal((yield* carriedFor(t, '2026-03', '2026-02'))['BASIC/EMPLOYEE'], RAISED - RATE);
			}).pipe(Effect.provide(workspace({ seed: base(), now: NOW })))
	);
});

// Break-it: a raise keyed ahead of its day, and its month drafted before that month begins.
describe('a raise dated ahead and a run made before its month', () => {
	const EARLY = '2026-01-20T02:00:00.000Z';
	const reach = (t: Kit, instant: string) =>
		Effect.sync(() => t.clock.set(instant)).pipe(Effect.andThen(t.run_due()));

	it.live('the draft is priced by the row’s date, and closes no sooner than the month begins', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			yield* raise(t, '2026-02-01');
			yield* (yield* t.as(t.admin)).create.payroll_run([
				{ entity_id: ENTITY, period: '2026-02', kind: 'ON_CYCLE' }
			]);
			yield* settled(t);
			const early = yield* runOf(t, '2026-02');
			const [slip, ...others] = yield* slipsOf(t, '2026-02');
			assert.deepEqual(others, []);
			assert.deepEqual([slip?.employment_id, basicOf(slip)], [FIRST, RAISED]);
			assert.equal((yield* refusal(closed(t, early))).key, 'errors.payroll_run_cycle_not_started');
			// its day comes and makes nothing: no row, no task; the run then closes
			yield* reach(t, '2026-02-01T01:00:00.000Z');
			assert.equal((yield* termsRows(t)).length, 2);
			assert.deepEqual(yield* failures(t), []);
			yield* closed(t, early);
			assert.equal((yield* runOf(t, '2026-02')).state, 'CLOSED');
		}).pipe(Effect.provide(workspace({ seed: base(), now: EARLY })))
	);

	it.live('moved to the next month before the run, it starts there', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			yield* raise(t, '2026-02-01');
			const filed = (yield* termsRows(t)).find((row) => row.id !== FIRST_TERMS);
			assert.ok(filed !== undefined);
			yield* (yield* t.as(t.admin)).update.contract_terms([
				{ target: filed, set: { effective_from: PlainDate.make('2026-03-01') } }
			]);
			yield* reach(t, '2026-02-01T01:00:00.000Z');
			yield* pay(t, '2026-02');
			yield* reach(t, '2026-03-01T01:00:00.000Z');
			yield* run(t, '2026-03');
			assert.equal(basicOf((yield* slipsOf(t, '2026-02'))[0]), RATE);
			assert.equal(basicOf((yield* slipsOf(t, '2026-03'))[0]), RAISED);
			assert.deepEqual(yield* carriedFor(t, '2026-03', '2026-02'), {});
			assert.deepEqual(yield* failures(t), []);
		}).pipe(Effect.provide(workspace({ seed: base(), now: EARLY })))
	);
});

// A mistake is corrected where it was recorded: wrong terms on their row, a stint that never was by deleting it.
describe('a mistake in a stint', () => {
	it.live('wrong terms are edited on the row that set them, and the next run pays them', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			yield* (yield* t.as(t.admin)).update.contract_terms([
				{
					target: yield* current(t.stored_query.contract_terms, FIRST_TERMS),
					set: { rate: { amount: RAISED, unit: 'MONTHLY' } }
				}
			]);
			yield* t.run_due();
			assert.equal((yield* termsRows(t)).length, 1);
			yield* run(t, '2026-02');
			const [slip, ...others] = yield* slipsOf(t, '2026-02');
			assert.deepEqual(others, []);
			assert.deepEqual([slip?.employment_id, basicOf(slip)], [FIRST, RAISED]);
			assert.deepEqual(yield* failures(t), []);
		}).pipe(Effect.provide(workspace({ seed: base(), now: NOW })))
	);

	// Break-it: delete the stint another one follows.
	it.live(
		'a stint without a payslip is deleted, and the one after it stands, pays, and is no exit; one with a payslip stays',
		() => {
			const seed = base();
			const from = '2026-02-01';
			const chain: Seed = {
				...seed,
				employment: (seed.employment ?? []).flatMap((row) => [
					{
						...row,
						effective_range: { from: '2025-01-01', to: '2026-01-31' },
						ending: { kind: 'transfer', to: NEXT }
					},
					{ ...row, id: NEXT, effective_range: { from, to: null } }
				]),
				contract_terms: (seed.contract_terms ?? []).flatMap((row) => [
					row,
					{ ...row, id: uuid(914), employment_id: NEXT, effective_from: from }
				]),
				statutory_parameters: (seed.statutory_parameters ?? []).flatMap((row) => [
					row,
					{ ...row, id: uuid(915), employment_id: NEXT, effective_from: from }
				])
			};
			const remove = (t: Kit, id: Id<'employment'>) =>
				Effect.all([t.as(t.admin), current(t.stored_query.employment, id)]).pipe(
					Effect.flatMap(([caller, target]) => caller.delete.employment([{ target }]))
				);
			return Effect.gen(function* () {
				const t = yield* TestWorkspace;
				yield* remove(t, FIRST);
				yield* t.run_due();
				assert.deepEqual(
					(yield* stints(t)).map((row) => row.id),
					[NEXT]
				);
				// its rows went with it
				assert.deepEqual(
					(yield* termsRows(t)).map((row) => row.employment_id),
					[NEXT]
				);
				const leave_catalog_entry = yield* t.stored_query.leave_catalog_entry({
					name: 'row',
					where: { encashment: { eq: true } },
					limit: 10
				});
				assert.deepEqual(leave_catalog_entry.rows, []);
				yield* run(t, '2026-02');
				assert.deepEqual(
					(yield* slipsOf(t, '2026-02')).map((slip) => slip.employment_id),
					[NEXT]
				);
				assert.deepEqual(yield* failures(t), []);
				// the payslip names the stint: it is corrected, never deleted
				assert.equal((yield* Effect.result(remove(t, NEXT)))._tag, 'Failure');
				assert.equal((yield* openOf(t)).id, NEXT);
			}).pipe(Effect.provide(workspace({ seed: chain, now: NOW })));
		}
	);
});

describe('a company before its first change', () => {
	it.live('takes the time zone of its law when none is said, and needs a law that has one', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			const admin = yield* t.as(t.admin);
			const create = (
				code: string,
				settings_code: string,
				own: { readonly time_zone?: Zone } = {}
			) => admin.create.entity([{ code, name: code, settings_code, ...own }]);
			yield* create('LAW', 'MY');
			yield* create('OWN', 'MY', { time_zone: 'Asia/Singapore' });
			assert.equal((yield* refusal(create('NONE', 'XX'))).key, 'errors.employment_no_law');
			const entity = yield* t.stored_query.entity({ name: 'row', limit: 10 });
			const zones = new Map(entity.rows.map((row) => [row.code, row.time_zone]));
			assert.equal(zones.get('LAW'), 'Asia/Kuala_Lumpur');
			assert.equal(zones.get('OWN'), 'Asia/Singapore');
		}).pipe(Effect.provide(workspace({ seed: base(), now: NOW })))
	);
	it.live('runs on the defaults: no change has to cover a period', () => {
		const seed = base();
		const later: Seed = {
			...seed,
			entity_change: (seed.entity_change ?? []).map((row) => ({
				...row,
				effective_from: '2026-02-01'
			}))
		};
		return Effect.gen(function* () {
			const t = yield* TestWorkspace;
			yield* run(t, '2026-01');
			assert.equal((yield* slipsOf(t, '2026-01')).length, 1);
		}).pipe(Effect.provide(workspace({ seed: later, now: NOW })));
	});
});

// transfer-semantics.md §3.1 and §4. The person moves from the original company to the new one on 1 November:
// The first company's annual leave has a `payout`, so the first company's last payslip pays out the days left and the new company opens its own
// keys.
// MY and SG are distinct keys for two copies of the same fictional rule set.
describe('a transfer across jurisdictions, in one flow', () => {
	const LATE = '2026-11-20T02:00:00.000Z';
	const OFFICE = {
		...AGREED,
		rate: { amount: 8000, unit: 'MONTHLY' as const },
		statutory_work_category: 'NON_MANUAL'
	};
	const WORKSPACE = new Set([
		'entity',
		'pay_group',
		'entity_change',
		'sys_user',
		'employee_profile',
		'employee_balance',
		'employment',
		'contract_terms',
		'statutory_parameters',
		'dependant',
		'shift_definition',
		'holiday',
		'roster_entry'
	]);
	const my = pack(
		'MY',
		'Asia/Kuala_Lumpur',
		{ ...OFFICE, residency_status: 'CITIZEN' },
		{},
		[],
		[]
	);
	const sg = pack('SG', 'Asia/Singapore', { ...OFFICE, residency_status: 'CITIZEN' }, {}, [], []);
	// Both synthetic laws need distinct row identities when installed side by side.
	const seed: Seed = withCompany(
		{
			...my,
			...Object.fromEntries(
				Object.entries(sg)
					.filter(([name]) => !WORKSPACE.has(name))
					.map(([name, rows]) => [
						name,
						[...(my[name] ?? []), ...rows.map((row, i) => ({ ...row, id: uuid(8100 + i) }))]
					])
			)
		},
		'SG',
		'Asia/Singapore'
	);
	const cashOuts = (t: Kit) =>
		t.stored_query
			.leave_catalog_entry({ name: 'row', where: { encashment: { eq: true } }, limit: 10 })
			.pipe(Effect.map((leave_catalog_entry) => leave_catalog_entry.rows));
	const annualLines = (slips: readonly { readonly breakdown: unknown }[]) =>
		slips.flatMap((slip) => breakdown(slip).lines.filter((line) => line.code === 'ANNUAL_LEAVE'));
	/** What the annual-leave keys of one scope hold of a measure. */
	const annual = (t: Kit, scope: string, measure: string) =>
		accountsIn(t).pipe(
			Effect.map((accounts) =>
				Object.entries(accounts.leave?.['ANNUAL_LEAVE'] ?? {})
					.filter(([period]) => period.startsWith(`${scope}.`))
					.reduce((total, [, measures]) => total + (measures[measure] ?? 0), 0)
			)
		);

	it.live(
		'the old leave is cashed out in the old law’s last run and the new scope opens empty',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				yield* syncAll(t);
				assert.ok((yield* annual(t, 'MY', 'entitled')) > 0);
				const held = yield* openOf(t);
				// the transfer sheet's two writes: the last day with the old company, the stint with the new one
				yield* end(t, held, '2026-10-31');
				const moving = yield* hire(t, '2026-11-01', OTHER, {
					agreed: OFFICE,
					parameters: { nationality: 'SG' },
					// service the group credits: the second company's leave needs three months behind it
					...(held.service_started_on == null ? {} : { service: String(held.service_started_on) })
				});
				yield* t.run_due();

				// nothing is keyed: the first company's last payslip settles what is left of its year itself
				assert.deepEqual(yield* cashOuts(t), []);
				const days = (yield* annual(t, 'MY', 'entitled')) - (yield* annual(t, 'MY', 'used'));
				assert.ok(days > 0);

				// The first company's last run pays those days and uses them up; the second company's first run pays none of them
				const october = yield* run(t, '2026-10');
				const last = yield* slipsOf(t, '2026-10');
				assert.deepEqual(
					last.map((slip) => slip.employment_id),
					[FIRST]
				);
				assert.deepEqual(
					annualLines(last).map((line) => line.direction),
					['ADD']
				);
				assert.deepEqual(
					// under the old scope's window: the new scope's leave is not the old payslip's to settle
					(breakdown(last[0]).cash_out ?? []).map((row) => [
						row.code,
						row.period.split('.')[0],
						row.amount
					]),
					[['ANNUAL_LEAVE', 'MY', days]]
				);
				// the payslip posts the days as used once the run is closed
				yield* closed(t, october);
				const used = yield* annual(t, 'MY', 'used');
				assert.equal(yield* annual(t, 'MY', 'entitled'), used);
				yield* run(t, '2026-11', undefined, OTHER);
				const first = yield* slipsOf(t, '2026-11', OTHER);
				assert.deepEqual(
					first.map((slip) => slip.employment_id),
					[moving]
				);
				assert.deepEqual(annualLines(first), []);

				// the second company's own entitlement, with nothing used: the first company's days stay under the first company's keys
				yield* syncAll(t);
				assert.ok((yield* annual(t, 'SG', 'entitled')) > 0);
				assert.equal(yield* annual(t, 'SG', 'used'), 0);
				assert.equal(yield* annual(t, 'MY', 'used'), used);
				assert.deepEqual(yield* cashOuts(t), []);
				assert.deepEqual(yield* failures(t), []);
				yield* t.run_due();
				assert.deepEqual(
					(yield* verify(storedReader(t), LATE.slice(0, 10)))
						.filter((finding) => finding.invariant !== 'W1')
						.map((finding) => `${finding.invariant} ${finding.message}`),
					[]
				);
			}).pipe(Effect.provide(workspace({ seed, now: LATE })))
	);
});
