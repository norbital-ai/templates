// What a run takes and leaves: only its own period's entries, one payslip across a renewal, a late claim for its own month,
// an off-cycle run's named entries, and a draft that follows its entries and holds none of them. End to end through
// `payroll_run.create`; the law pack is only the fixture, and a figure is the fixture's own input or another run's output.
import assert from 'node:assert/strict';
import { describe, it } from '@effect/vitest';
import { PlainDate } from '@norbital-ai/fuselage';
import { TestWorkspace } from '@norbital-ai/fuselage-cli/test';
import { Effect, Schema } from 'effect';
import { PayslipBreakdown } from '../../src/data/model/payroll_run/service/payslip_breakdown.ts';
import { idOf, objectValue } from '../../src/lib/reads.ts';
import { books } from '../books.ts';
import {
	RESIGNED,
	ENTITY,
	WORK,
	current,
	pack,
	uuid,
	workspace,
	stintOver,
	refusal,
	packTerms,
	Company,
	type Stage
} from '../kit.ts';
import { closed, dropped, pay, run as drafted, settled, slip } from '../pay_kit.ts';

/** February's payslip lines, by code. */
const lines = (t: Stage) =>
	slip(t, '2026-02').pipe(
		Effect.map(({ breakdown }) =>
			Object.fromEntries(breakdown.lines.map((line) => [line.code, line.amount]))
		)
	);
/** February's payslip lines for this seed, in a workspace of its own. */
const run = (seed: Seed) =>
	Company.pipe(
		Effect.tap((t) => drafted(t, '2026-02')),
		Effect.flatMap(lines),
		Effect.provide(books({ seed, now: '2026-02-20T02:00:00.000Z' }))
	);
type Seed = ReturnType<typeof pack>;
const terms = (salary: number) => ({
	...packTerms(salary, 'MANUAL_LABOUR'),
	normal_hours_per_week: 48,
	normal_days_per_week: 6
});
/**
 * The pack's one stint ended on `to`, and a second with the same company from the next day `from` to `until`, on the
 * same terms or at `amount`: a renewal. Each stint's first rows are dated its first day.
 */
const renewed = (
	seed: Seed,
	to: string,
	from: string,
	until: string | null = null,
	amount?: number
) => {
	const [stint = {}] = seed.employment ?? [];
	const [agreed = {}] = seed.contract_terms ?? [];
	const [told = {}] = seed.statutory_parameters ?? [];
	return {
		employment: [
			// renewed: the first stint is transferred to the one that starts the day after
			{
				...stint,
				effective_range: { from: '2025-01-01', to },
				ending: { kind: 'transfer', to: uuid(7) }
			},
			{
				...stint,
				id: uuid(7),
				effective_range: { from, to: until },
				...(until === null ? {} : { ending: RESIGNED })
			}
		],
		contract_terms: [
			agreed,
			{
				...agreed,
				id: uuid(16),
				employment_id: uuid(7),
				effective_from: from,
				...(amount === undefined ? {} : { rate: { amount, unit: 'MONTHLY' } })
			}
		],
		statutory_parameters: [
			told,
			{ ...told, id: uuid(17), employment_id: uuid(7), effective_from: from }
		]
	};
};

describe('what a run takes', () => {
	it.live(
		'a run prices only its own period: leave and claims dated elsewhere do not touch it',
		() => {
			const seed = pack('MY', 'Asia/Kuala_Lumpur', terms(3120), {}, [], []);
			const half = (date: string) => [
				{ date, part: 'AM' },
				{ date, part: 'PM' }
			];
			const entry = { entity_id: ENTITY, employment_id: uuid(6) };
			const holding = (
				days: readonly string[],
				claims: readonly (readonly [string, number])[]
			) => ({
				...seed,
				leave_catalog_entry: [{ ...entry, id: uuid(200), catalog_code: 'NPL' }],
				leave_catalog_entry_day: days.flatMap(half).map((day, index) => ({
					id: uuid(210 + index),
					leave_entry_id: uuid(200),
					incurred_on: day.date,
					part: day.part
				})),
				claim_catalog_entry: claims.map(([incurred_on, quantity], index) => ({
					...entry,
					id: uuid(201 + index),
					catalog_code: 'MEDICAL_CLAIM',
					quantity,
					incurred_on
				}))
			});
			return Effect.gen(function* () {
				const own = yield* run(holding(['2026-02-10'], [['2026-02-05', 40]]));
				const among = yield* run(
					holding(
						['2026-01-06', '2026-02-10', '2026-03-03'],
						[
							['2026-02-05', 40],
							['2026-03-05', 60]
						]
					)
				);
				// one unpaid day and one claim, not the three and two on file: the payslip of February's rows alone
				assert.deepEqual(among, own);
				assert.equal(own.BASIC, 3120);
				assert.ok((own.NPL ?? 0) > 0, JSON.stringify(own));
				assert.equal(own.MEDICAL_CLAIM, 40);
			});
		}
	);

	it.live('a renewal inside the period is one payslip, on the stint in force at its end', () => {
		const seed = pack('MY', 'Asia/Kuala_Lumpur', terms(3120), {}, [], []);
		return run({
			...seed,
			...renewed(seed, '2026-02-15', '2026-02-16', null, 3380)
		}).pipe(Effect.map((paid) => assert.equal(paid.BASIC, 3380)));
	});

	it.live('overtime follows the attendance period, across a stint that ended in it', () => {
		// attendance runs from the 21st to the 20th: the first and last days are other cycles'
		const inside = [
			{ date: '2026-01-26', shift: WORK, hours: 10, overtime: 2 },
			{ date: '2026-02-10', shift: WORK, hours: 9, overtime: 1 }
		];
		const cutoff = (days: Parameters<typeof pack>[4]): Seed => {
			const seed = pack('MY', 'Asia/Kuala_Lumpur', terms(3380), {}, days, []);
			return {
				...seed,
				pay_group: (seed.pay_group ?? []).map((row) => ({
					...row,
					payment_schedule: { ...objectValue(row.payment_schedule), pay_cutoff_day: 21 }
				}))
			};
		};
		const seed = cutoff([
			{ date: '2026-01-20', shift: WORK, hours: 12, overtime: 4 },
			...inside,
			{ date: '2026-02-24', shift: WORK, hours: 12, overtime: 4 }
		]);
		return Effect.gen(function* () {
			const split = yield* run({
				...seed,
				...renewed(seed, '2026-01-31', '2026-02-01'),
				roster_entry: (seed.roster_entry ?? []).map((row) =>
					String(row.work_date) < '2026-02-01' ? row : { ...row, employment_id: uuid(7) }
				)
			});
			// the same overtime as one stint holding only the window's two days
			const whole = yield* run(cutoff(inside));
			assert.ok((whole.OVERTIME ?? 0) > 0, JSON.stringify(whole));
			assert.equal(split.OVERTIME, whole.OVERTIME);
		});
	});

	it.live(
		'a leave entry dated before a change of law still counts in the run that pays after it',
		() => {
			const seed = pack('MY', 'Asia/Kuala_Lumpur', terms(2800), {}, [], []);
			return run({
				...seed,
				pay_group: (seed.pay_group ?? []).map((row) => ({
					...row,
					payment_schedule: { ...objectValue(row.payment_schedule), non_working_weekdays: [] }
				})),
				// the row changes between the day taken and the pay date: the entry names it by code
				jurisdiction_change: [
					...(seed.jurisdiction_change ?? []),
					{
						id: uuid(320),
						jurisdiction_code: 'MY',
						effective_from: '2026-02-15',
						law: { leave_catalog: { NPL: { description: 'No-pay leave, reworded' } } }
					}
				],
				leave_catalog_entry: [
					{
						id: uuid(300),
						employment_id: uuid(6),
						catalog_code: 'NPL'
					}
				],
				leave_catalog_entry_day: [
					{ id: uuid(310), leave_entry_id: uuid(300), incurred_on: '2026-02-10', part: 'AM' },
					{ id: uuid(311), leave_entry_id: uuid(300), incurred_on: '2026-02-10', part: 'PM' }
				]
			}).pipe(
				Effect.map((paid) => {
					// BASIC stays the contract salary; the unpaid day is the leave row's line
					assert.equal(paid.BASIC, 2800);
					assert.ok((paid.NPL ?? 0) > 0, JSON.stringify(paid));
				})
			);
		}
	);

	it.live(
		'a claim entered after its month was closed is carried by the next run for that month, once',
		() => {
			const seed = pack('MY', 'Asia/Kuala_Lumpur', terms(2800), {}, [], []);
			/** The claim lines on a period's payslip: the period each is for, and its amount. */
			const paid = (t: Stage, period: string) =>
				slip(t, period).pipe(
					Effect.map(({ breakdown }) =>
						breakdown.lines
							.filter((line) => line.code === 'MEDICAL_CLAIM')
							.map((line) => [line.period, line.amount])
					)
				);
			return Effect.gen(function* () {
				const t = yield* Company;
				yield* pay(t, '2026-01');
				yield* (yield* t.as(t.admin)).create.claim_catalog_entry([
					{
						employment_id: idOf('employment', uuid(6)),
						catalog_code: 'MEDICAL_CLAIM',
						quantity: '45',
						incurred_on: PlainDate.make('2026-01-20')
					}
				]);
				const february = yield* pay(t, '2026-02');
				assert.deepEqual(yield* paid(t, '2026-01'), []);
				assert.deepEqual(yield* paid(t, '2026-02'), [['2026-01', 45]]);
				const claim_catalog_entry = yield* t.stored_query.claim_catalog_entry({
					name: 'row',
					limit: 1
				});
				assert.equal(claim_catalog_entry.rows[0]?.payroll_run_id, february.id);
				yield* drafted(t, '2026-03');
				assert.deepEqual(yield* paid(t, '2026-03'), []);
			}).pipe(Effect.provide(books({ seed, now: '2026-02-20T02:00:00.000Z' })));
		}
	);

	it.live('an off-cycle run pays only the entries it names, and no salary', () => {
		const seed = pack('MY', 'Asia/Kuala_Lumpur', terms(2800), {}, [], []);
		return Effect.gen(function* () {
			const t = yield* TestWorkspace;
			const refused = yield* refusal(
				t
					.as(t.admin)
					.pipe(
						Effect.andThen((caller) =>
							caller.create.payroll_run([
								{ entity_id: ENTITY, period: '2026-02', kind: 'OFF_CYCLE' }
							])
						)
					)
			);
			assert.equal(refused.key, 'errors.payroll_run_choose_pays');
			yield* (yield* t.as(t.admin)).create.adhoc_catalog_entry([
				{
					employment_id: idOf('employment', uuid(6)),
					catalog_code: 'BONUS',
					description: 'Performance bonus',
					quantity: '1000',
					incurred_on: PlainDate.make('2026-02-20')
				}
			]);
			const entry = (yield* t.stored_query.adhoc_catalog_entry({ name: 'row', limit: 1 })).rows[0];
			assert.ok(entry !== undefined);
			yield* (yield* t.as(t.admin)).create.payroll_run([
				{
					entity_id: ENTITY,
					period: '2026-02',
					kind: 'OFF_CYCLE',
					adhoc: [{ id: entry.id, revision: entry.revision }]
				}
			]);
			yield* settled(t);
			const got = yield* Effect.all(
				{
					payslip: t.stored_query.payslip({ name: 'row', limit: 10 }),
					payroll_run: t.stored_query.payroll_run({ name: 'row', limit: 1 }),
					adhoc_catalog_entry: t.stored_query.adhoc_catalog_entry({ name: 'row', limit: 1 })
				},
				{ concurrency: 'unbounded' }
			);
			assert.equal(got.payslip.rows.length, 1);
			assert.equal(String(got.payroll_run.rows[0]?.pay_date), '2026-02-20');
			assert.notEqual(got.adhoc_catalog_entry.rows[0]?.payroll_run_id, null);
			const { lines } = Schema.decodeUnknownSync(PayslipBreakdown)(got.payslip.rows[0]?.breakdown);
			assert.equal(lines.find((line) => line.code === 'BONUS')?.amount, 1000);
			assert.equal(
				lines.some((line) => line.code === 'BASIC'),
				false
			);
		}).pipe(Effect.provide(workspace({ seed, now: '2026-02-20T02:00:00.000Z' })));
	});

	it.live(
		'a draft follows its entries and holds none: deleted, it takes only its payslips; closed, it is locked',
		() => {
			const seed = pack(
				'MY',
				'Asia/Kuala_Lumpur',
				terms(2800),
				{},
				[{ date: '2026-02-10', shift: WORK, hours: 9, overtime: 1 }],
				[]
			);
			return Effect.gen(function* () {
				const t = yield* TestWorkspace;
				const admin = yield* t.as(t.admin);
				yield* admin.create.claim_catalog_entry([
					{
						employment_id: idOf('employment', uuid(6)),
						catalog_code: 'MEDICAL_CLAIM',
						quantity: '45',
						incurred_on: PlainDate.make('2026-02-12')
					}
				]);
				const draft = yield* drafted(t, '2026-02');
				const first = yield* lines(t);
				assert.equal(first.MEDICAL_CLAIM, 45);
				assert.ok((first.OVERTIME ?? 0) > 0);
				const entries = Effect.all(
					{
						claim_catalog_entry: t.stored_query.claim_catalog_entry({ name: 'row', limit: 1 }),
						roster_entry: t.stored_query.roster_entry({ name: 'row', limit: 1 })
					},
					{ concurrency: 'unbounded' }
				).pipe(
					Effect.map((got) => {
						const [claim] = got.claim_catalog_entry.rows;
						const [day] = got.roster_entry.rows;
						assert.ok(claim !== undefined && day !== undefined);
						return { claim, day };
					})
				);
				const { claim, day } = yield* entries;
				assert.equal(claim.payroll_run_id, null);
				yield* admin.transaction([
					admin.update.claim_catalog_entry([{ target: claim, set: { quantity: '50' } }]),
					admin.update.roster_entry([{ target: day, set: { planned_overtime_intervals: [] } }])
				]);
				yield* settled(t);
				const edited = yield* lines(t);
				assert.equal(edited.MEDICAL_CLAIM, 50);
				assert.equal(edited.OVERTIME ?? 0, 0);

				yield* dropped(t, draft);
				const left = yield* Effect.all(
					{
						payroll_run: t.stored_query.payroll_run({ name: 'row', limit: 1 }),
						payslip: t.stored_query.payslip({ name: 'row', limit: 1 })
					},
					{ concurrency: 'unbounded' }
				);
				assert.equal(left.payroll_run.rows.length + left.payslip.rows.length, 0);
				assert.equal(String((yield* entries).claim.quantity), '50');

				// the same cycle runs again, and closed names the claim it paid
				const again = yield* drafted(t, '2026-02');
				yield* closed(t, again);
				assert.deepEqual(yield* lines(t), edited);
				assert.equal((yield* entries).claim.payroll_run_id, again.id);
				const refused = yield* refusal(
					admin.delete.payroll_run([
						{ target: yield* current(t.stored_query.payroll_run, again.id) }
					])
				);
				// a closed run is locked (`closed_run`): the engine refuses the delete before any callback
				assert.equal(refused.code, 'locked');
			}).pipe(Effect.provide(workspace({ seed, now: '2026-02-20T02:00:00.000Z' })));
		}
	);

	it.live('a leaver is paid the days employed once, across a renewal', () => {
		const seed = pack('MY', 'Asia/Kuala_Lumpur', terms(1960), {}, [], []);
		const leaving = (stints: Seed): Seed => ({
			...seed,
			pay_group: (seed.pay_group ?? []).map((row) => ({
				...row,
				payment_schedule: { ...objectValue(row.payment_schedule), non_working_weekdays: [] }
			})),
			...stints
		});
		return Effect.gen(function* () {
			const split = yield* run(leaving(renewed(seed, '2026-02-04', '2026-02-05', '2026-02-10')));
			const whole = yield* run(
				leaving({
					employment: (seed.employment ?? []).map((row) => ({
						...row,
						effective_range: { from: '2025-01-01', to: '2026-02-10' },
						ending: RESIGNED
					}))
				})
			);
			// BASIC is the contract salary; the days not employed come off once, as for one stint to the same last day
			assert.equal(split.BASIC, 1960);
			assert.ok((split.PRORATED ?? 0) > 0, JSON.stringify(split));
			assert.deepEqual(split, whole);
		});
	});

	it.live(
		'leave across two months: each run takes its own dates from the entry, and the last names it',
		() => {
			const seed = pack('MY', 'Asia/Kuala_Lumpur', terms(3120), {}, [], []);
			const entry = idOf('leave_catalog_entry', uuid(200));
			return Effect.gen(function* () {
				const t = yield* Company;
				const stored = t.stored_query
					.leave_catalog_entry({ name: 'row', limit: 1 })
					.pipe(Effect.map((leave_catalog_entry) => leave_catalog_entry.rows[0]));
				yield* pay(t, '2026-01');
				assert.equal((yield* stored)?.payroll_run_id, null);
				const february = yield* pay(t, '2026-02');
				const got = yield* t.stored_query.payslip({ name: 'facts', limit: 10 });
				const line = (period: string, code: string) =>
					got.rows
						.filter((row) => row.payroll_run_id?.period === period)
						.flatMap((row) => Schema.decodeUnknownSync(PayslipBreakdown)(row.breakdown).lines)
						.find((row) => row.code === code)?.amount ?? 0;
				// February's half day, from the entry January took a day of: its own line, less than January's whole day, and
				// BASIC stays the contract salary
				assert.ok(line('2026-02', 'NPL') > 0);
				assert.ok(line('2026-02', 'NPL') < line('2026-01', 'NPL'));
				assert.equal(line('2026-02', 'BASIC'), 3120);
				assert.equal((yield* stored)?.payroll_run_id, february.id);
			}).pipe(
				Effect.provide(
					books({
						seed: {
							...seed,
							leave_catalog_entry: [
								{
									id: entry,
									employment_id: uuid(6),
									catalog_code: 'NPL'
								}
							],
							leave_catalog_entry_day: [
								{ id: uuid(650), leave_entry_id: entry, incurred_on: '2026-01-06', part: 'AM' },
								{ id: uuid(651), leave_entry_id: entry, incurred_on: '2026-01-06', part: 'PM' },
								{ id: uuid(652), leave_entry_id: entry, incurred_on: '2026-02-10', part: 'AM' }
							]
						},
						now: '2026-02-26T02:00:00.000Z'
					})
				)
			);
		}
	);
});

describe('an entry dated after the last day', () => {
	// keyed while the person was still employed: on file when the last day was recorded
	const held = (id: number, incurred_on: string, quantity: number) => ({
		id: uuid(id),
		employment_id: uuid(6),
		catalog_code: 'BONUS',
		description: 'Bonus',
		quantity,
		incurred_on
	});
	it.live(
		'is refused where its row pays no one who has left; one on file is neither paid nor shown as paid, also by the later run that puts its person right',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				const bonus = (day: string, quantity: string) =>
					t.as(t.admin).pipe(
						Effect.flatMap((admin) =>
							admin.create.adhoc_catalog_entry([
								{
									employment_id: idOf('employment', uuid(6)),
									catalog_code: 'BONUS',
									description: 'Bonus',
									quantity,
									incurred_on: PlainDate.unsafe(day)
								}
							])
						)
					);
				assert.match(
					(yield* refusal(bonus('2026-02-06', '90'))).message,
					/BONUS.* is not allowed here: its eligibility rule says no/
				);
				yield* pay(t, '2026-01');
				// inside the employment, and keyed once its month is closed
				yield* bonus('2026-01-12', '30');
				const february = yield* pay(t, '2026-02');
				assert.deepEqual(
					(yield* slip(t, '2026-02')).breakdown.lines
						.filter((line) => line.code === 'BONUS')
						.map((line) => [line.period, line.amount]),
					[['2026-01', 30]]
				);
				const adhoc_catalog_entry = yield* t.stored_query.adhoc_catalog_entry({
					name: 'row',
					limit: 5
				});
				assert.deepEqual(
					Object.fromEntries(
						adhoc_catalog_entry.rows.map((row) => [row.incurred_on, row.payroll_run_id])
					),
					{ '2026-01-12': february.id, '2026-01-20': null, '2026-02-05': null }
				);
			}).pipe(
				Effect.provide(
					workspace({
						seed: {
							...stintOver(
								pack('ZZ', 'Asia/Kuala_Lumpur', terms(3120), {}, [], []),
								'2025-06-01',
								'2026-01-15'
							),
							adhoc_catalog_entry: [held(900, '2026-01-20', 70), held(901, '2026-02-05', 80)]
						},
						now: '2026-02-20T02:00:00.000Z'
					})
				)
			)
	);
});
