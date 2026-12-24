// What a run prices when its pay group's schedule attends in arrears or splits the month, as an HR controller runs it:
// every entry is priced once, by the run whose window holds it, names that run once it is closed, and is never priced by a
// run without its person's payslip. The schedule is the pay group's; the law pack is only the fixture.
import assert from 'node:assert/strict';
import { describe, it } from '@effect/vitest';
import { Instant, PlainDate } from '@norbital-ai/fuselage';
import { TestWorkspace, type Kit } from '@norbital-ai/fuselage-cli/test';
import { DateTime, Duration, Effect, Schema } from 'effect';
import { attendanceOf, cycleOf } from '../../src/data/model/payroll_run/service/pay_cycle.ts';
import { PayslipBreakdown } from '../../src/data/model/payroll_run/service/payslip_breakdown.ts';
import { idOf } from '../../src/lib/reads.ts';
import {
	RESIGNED,
	EMPLOYMENT,
	ENTITY,
	OFF,
	WORK,
	leaveCreate,
	pack,
	uuid,
	wholeDays,
	workspace,
	storedQuery,
	decimalNumber,
	packTerms,
	nearestCent
} from '../kit.ts';
import { carriedFor, closed, ownLines, settled } from '../pay_kit.ts';

const STINT = idOf('employment', EMPLOYMENT);
type Seed = ReturnType<typeof pack>;
// A twice-monthly schedule: two halves a month, each attending the half before it
const ARREARS = {
	frequency: 'SEMI_MONTHLY',
	business_day: 'PREVIOUS',
	non_working_weekdays: [0, 6],
	short_month: 'LAST_DAY',
	pay_days: [15, 31],
	pay_cutoff_day: 16
};
/** One person's stint over these days; `changes` are the firsts of months its terms are agreed again from. */
const seedOf = (
	amount: number,
	effective_range: { readonly from: string; readonly to: string | null },
	days: Parameters<typeof pack>[4] = [],
	changes: readonly string[] = []
): Seed => {
	const seed = pack('MY', 'Asia/Kuala_Lumpur', packTerms(amount, 'MANUAL_LABOUR'), {}, days, []);
	return {
		...seed,
		pay_group: (seed.pay_group ?? []).map((row) => ({ ...row, payment_schedule: ARREARS })),
		employment: (seed.employment ?? []).map((row) => ({
			...row,
			effective_range,
			...(effective_range.to === null ? {} : { ending: RESIGNED })
		})),
		contract_terms: [
			...(seed.contract_terms ?? []),
			...changes.map((effective_from, index) => ({
				id: uuid(7 + index),
				employment_id: EMPLOYMENT,
				effective_from,
				rate: { amount, unit: 'MONTHLY' }
			}))
		]
	};
};
const run = (t: Kit, period: string) =>
	t
		.as(t.member(['hr_controller']))
		.pipe(
			Effect.andThen((caller) =>
				caller.act({ 'payroll_run.create': [{ entity_id: ENTITY, period, kind: 'ON_CYCLE' }] })
			)
		)
		.pipe(Effect.andThen(settled(t)));
const close = (t: Kit, period: string) =>
	Effect.gen(function* () {
		const draft = yield* runOf(t, period);
		assert.ok(draft !== undefined, `${period} did not run`);
		yield* closed(t, draft);
	});
const pay = (t: Kit, period: string) => run(t, period).pipe(Effect.andThen(close(t, period)));
const runIds = (t: Kit) =>
	storedQuery(t, { payroll_run: { limit: 100 } }).pipe(
		Effect.map(
			(got) => new Map(got.payroll_run.rows.map((row) => [row.period, String(row.id)] as const))
		)
	);
/** A period's run, as stored. */
const runOf = (t: Kit, period: string) =>
	storedQuery(t, { payroll_run: { where: { period: { eq: period } }, limit: 1 } }).pipe(
		Effect.map((got) => got.payroll_run.rows[0])
	);
/** The one payslip of a period's run, as lines and statutory rows; undefined when the run paid nobody. */
const slipOf = (t: Kit, period: string) =>
	storedQuery(t, { payslip: { limit: 100 }, payroll_run: { limit: 100 } }).pipe(
		Effect.map((got) => {
			const ran = got.payroll_run.rows.find((row) => row.period === period);
			const slip = got.payslip.rows.find((row) => row.payroll_run_id === ran?.id);
			return slip === undefined
				? undefined
				: Schema.decodeUnknownSync(PayslipBreakdown)(slip.breakdown);
		})
	);
const lineOf = (slip: PayslipBreakdown | undefined, code: string) =>
	slip?.lines
		.filter((line) => line.code === code)
		.reduce((total, line) => total + line.amount, 0) ?? 0;
const unpaidLeave = (t: Kit, ...dates: readonly string[]) =>
	t.as(t.admin).pipe(
		Effect.andThen((caller) =>
			caller.act({
				'leave_catalog_entry.create': [
					leaveCreate({
						entity_id: ENTITY,
						employment_id: STINT,
						catalog_code: 'NPL',
						days: wholeDays(...dates)
					})
				]
			})
		)
	);
/** The run each entry names as the one that paid it. */
const paidBy = (t: Kit) =>
	storedQuery(t, {
		leave_catalog_entry: { limit: 100 },
		adhoc_catalog_entry: { limit: 100 }
	}).pipe(
		Effect.map((got) => ({
			leave: got.leave_catalog_entry.rows.map((row) => row.payroll_run_id),
			adhoc: got.adhoc_catalog_entry.rows.map((row) => row.payroll_run_id)
		}))
	);

describe('leave in an arrears window', () => {
	it.live('is deducted by the run whose attendance holds it, and names that run', () => {
		const seed = seedOf(30_000, { from: '2025-01-01', to: null });
		return Effect.gen(function* () {
			const t = yield* TestWorkspace;
			yield* unpaidLeave(t, '2026-01-07');
			// the first half pays 1–15 January but attends 16–31 December: the 7th is not its own
			yield* pay(t, '2026-01-1');
			assert.deepEqual((yield* paidBy(t)).leave, [null]);
			assert.equal(lineOf(yield* slipOf(t, '2026-01-1'), 'NPL'), 0);
			yield* pay(t, '2026-01-2');
			assert.deepEqual((yield* paidBy(t)).leave, [(yield* runIds(t)).get('2026-01-2')]);
			assert.ok(lineOf(yield* slipOf(t, '2026-01-2'), 'NPL') > 0);
		}).pipe(Effect.provide(workspace({ seed, now: '2026-02-20T02:00:00.000Z' })));
	});
});

describe('a leaver', () => {
	it.live(
		'is paid everything up to the last day by the run covering it, and nothing by a later run',
		() => {
			const seed = seedOf(30_000, { from: '2025-01-01', to: '2026-02-11' }, [
				{ date: '2026-02-09', shift: WORK, hours: 10, overtime: 2 }
			]);
			return Effect.gen(function* () {
				const t = yield* TestWorkspace;
				yield* unpaidLeave(t, '2026-02-05');
				yield* t.as(t.admin).pipe(
					Effect.andThen((caller) =>
						caller.act({
							'adhoc_catalog_entry.create': [
								{
									entity_id: ENTITY,
									employment_id: STINT,
									catalog_code: 'BONUS',
									description: 'Last half',
									quantity: '1000',
									incurred_on: PlainDate.make('2026-02-11')
								}
							]
						})
					)
				);
				for (const period of ['2026-01-1', '2026-01-2', '2026-02-1', '2026-02-2'])
					yield* pay(t, period);
				const last = yield* slipOf(t, '2026-02-1');
				assert.equal(lineOf(last, 'BONUS'), 1000);
				assert.ok(lineOf(last, 'OVERTIME') > 0);
				assert.equal(yield* slipOf(t, '2026-02-2'), undefined);
				const final = (yield* runIds(t)).get('2026-02-1');
				assert.deepEqual(yield* paidBy(t), { leave: [final], adhoc: [final] });
			}).pipe(Effect.provide(workspace({ seed, now: '2026-03-20T02:00:00.000Z' })));
		}
	);
});

describe('a change of terms', () => {
	it.live('is not an exit: the half before it withholds, never refunds', () => {
		const seed = seedOf(60_000, { from: '2025-01-01', to: null }, [], ['2026-02-01']);
		return Effect.gen(function* () {
			const t = yield* TestWorkspace;
			yield* pay(t, '2026-01-1');
			yield* run(t, '2026-01-2');
			const wtax = (slip: PayslipBreakdown | undefined) =>
				slip?.statutory.find((row) => row.code === 'TAX')?.employee ?? 0;
			assert.ok(wtax(yield* slipOf(t, '2026-01-1')) > 0);
			assert.ok(wtax(yield* slipOf(t, '2026-01-2')) > 0);
		}).pipe(Effect.provide(workspace({ seed, now: '2026-02-20T02:00:00.000Z' })));
	});
});

describe('a run after closed halves nothing changed', () => {
	const NOW = '2026-02-20T02:00:00.000Z';
	const PERIOD = '2026-02-1';
	const cycle = (key: string) => {
		const found = cycleOf(ARREARS, key);
		assert.ok(found !== undefined);
		return found;
	};
	/** The day the attendance a half pays starts. */
	const attendedFrom = (key: string) => attendanceOf(ARREARS, cycle(key)).from;
	const rosterOf = (from: string, to: string) =>
		Array.from(
			{
				length:
					Duration.toDays(DateTime.distance(DateTime.makeUnsafe(from), DateTime.makeUnsafe(to))) + 1
			},
			(_, i) => DateTime.formatIsoDate(DateTime.add(DateTime.makeUnsafe(from), { days: i }))
		)
			.map(String)
			.map((date) =>
				[0, 6].includes(new Date(`${date}T00:00:00Z`).getUTCDay())
					? { date, shift: OFF, hours: 0 }
					: { date, shift: WORK, hours: 8 }
			);
	/** What the period's payslip pays, without the ids each workspace mints. */
	const figures = (t: Kit) =>
		storedQuery(t, { payslip: { limit: 100 }, payroll_run: { limit: 100 } }).pipe(
			Effect.map((got) => {
				const ran = got.payroll_run.rows.find((row) => row.period === PERIOD);
				const slip = got.payslip.rows.find((row) => row.payroll_run_id === ran?.id);
				assert.ok(slip !== undefined);
				const { checkpoints, lines, statutory } = Schema.decodeUnknownSync(PayslipBreakdown)(
					slip.breakdown
				);
				return {
					net: decimalNumber(slip.net_pay),
					checkpoints: checkpoints.map(({ code, value }) => [code, value]),
					lines: lines.map(({ code, amount, direction, party }) => [
						code,
						amount,
						direction,
						party
					]),
					statutory
				};
			})
		);
	/** The half's figures once these before it are closed, on a roster from the first of them. */
	const paidAfter = (...before: readonly string[]) =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			yield* unpaidLeave(t, '2026-01-20');
			for (const period of before) yield* pay(t, period);
			yield* run(t, PERIOD);
			return yield* figures(t);
		}).pipe(
			Effect.provide(
				workspace({
					seed: seedOf(
						30_000,
						{ from: '2025-01-01', to: null },
						rosterOf(attendedFrom(before[0] ?? PERIOD), cycle(PERIOD).to)
					),
					now: NOW
				})
			)
		);

	it.live('pays what a run with no history pays', () =>
		Effect.gen(function* () {
			assert.deepEqual(
				yield* paidAfter('2025-12-1', '2025-12-2', '2026-01-1', '2026-01-2'),
				yield* paidAfter()
			);
		})
	);
});

describe('attendance a run has priced', () => {
	const NOW = '2026-02-20T02:00:00.000Z';
	const LOAN = uuid(950);
	const seed = seedOf(30_000, { from: '2025-01-01', to: null });
	/** A day planned as work: clocked from eight to four, or never, an absence. */
	const roster = (t: Kit, date: string, clocked = false) =>
		t.as(t.admin).pipe(
			Effect.andThen((caller) =>
				caller.act({
					'roster_entry.create': [
						{
							employment_id: STINT,
							work_date: PlainDate.unsafe(date),
							shift_definition_id: idOf('shift_definition', WORK),
							...(clocked
								? {
										actual_worked_intervals: [
											{
												start: Instant.unsafe(`${date}T00:00:00.000Z`),
												end: Instant.unsafe(`${date}T08:00:00.000Z`)
											}
										]
									}
								: {})
						}
					]
				})
			),
			Effect.andThen(settled(t))
		);
	it.live(
		'a roster day under a draft is in it; one of a closed half is carried by the next run',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				// the first half of February attends 16–31 January
				yield* run(t, '2026-02-1');
				assert.equal(lineOf(yield* slipOf(t, '2026-02-1'), 'PRORATED'), 0);
				yield* roster(t, '2026-01-20');
				const draft = yield* slipOf(t, '2026-02-1');
				const missed = lineOf(draft, 'PRORATED');
				assert.ok(missed > 0);
				// a day after what the run prices leaves it as it is
				yield* roster(t, '2026-02-17');
				assert.deepEqual(yield* slipOf(t, '2026-02-1'), draft);
				yield* close(t, '2026-02-1');
				// one of the eleven days missed was worked after all
				yield* roster(t, '2026-01-21', true);
				assert.deepEqual(yield* slipOf(t, '2026-02-1'), draft);
				yield* run(t, '2026-02-2');
				const carried = yield* carriedFor(t, '2026-02-2', '2026-02-1');
				assert.equal(carried['PRORATED/EMPLOYEE'], nearestCent(missed / 11));
			}).pipe(Effect.provide(workspace({ seed, now: NOW })))
	);
	it.live(
		'an instalment under a draft is in it; one of a closed half is carried by the next run',
		() => {
			const withLoan: Seed = {
				...seed,
				loan_catalog_entry: [
					{
						id: LOAN,
						entity_id: ENTITY,
						employment_id: uuid(6),
						catalog_code: 'LOAN_RECOVERY_FESTIVE_ADVANCE',
						quantity: 1000,
						repayment_period: { from: '2026-01-01', to: '2026-06-30' }
					}
				]
			};
			const instalment = (t: Kit, date: string, amount: string) =>
				t.as(t.admin).pipe(
					Effect.andThen((caller) =>
						caller.act({
							'loan_catalog_entry_repayment.create': [
								{
									entity_id: ENTITY,
									employment_id: STINT,
									loan_id: idOf('loan_catalog_entry', LOAN),
									amount,
									paid_on: PlainDate.unsafe(date)
								}
							]
						})
					),
					Effect.andThen(settled(t))
				);
			return Effect.gen(function* () {
				const t = yield* TestWorkspace;
				yield* run(t, '2026-02-1');
				yield* instalment(t, '2026-01-20', '40');
				assert.equal(lineOf(yield* slipOf(t, '2026-02-1'), 'LOAN_RECOVERY_FESTIVE_ADVANCE'), 40);
				yield* close(t, '2026-02-1');
				yield* instalment(t, '2026-01-21', '100');
				// the second half deducts it for the half that held its date
				yield* run(t, '2026-02-2');
				assert.deepEqual(
					(yield* slipOf(t, '2026-02-2'))?.lines
						.filter((line) => line.code === 'LOAN_RECOVERY_FESTIVE_ADVANCE')
						.map((line) => [line.period, line.direction, line.amount]),
					[['2026-02-1', 'DEDUCT', 100]]
				);
			}).pipe(Effect.provide(workspace({ seed: withLoan, now: NOW })));
		}
	);
});

describe('a claim entered after its run', () => {
	it.live(
		'dated last month, before the terms changed, is carried by the next run for its own period',
		() => {
			const seed = seedOf(30_000, { from: '2025-01-01', to: null }, [], ['2026-02-01']);
			return Effect.gen(function* () {
				const t = yield* TestWorkspace;
				yield* pay(t, '2026-01-2');
				yield* t.as(t.admin).pipe(
					Effect.andThen((caller) =>
						caller.act({
							'claim_catalog_entry.create': [
								{
									entity_id: ENTITY,
									employment_id: STINT,
									catalog_code: 'MEDICAL_CLAIM',
									quantity: '500',
									incurred_on: PlainDate.make('2026-01-10')
								}
							]
						})
					)
				);
				// the first half of February is paid under the terms agreed from February
				yield* pay(t, '2026-02-1');
				assert.deepEqual(
					(yield* slipOf(t, '2026-02-1'))?.lines
						.filter((line) => line.code === 'MEDICAL_CLAIM')
						.map((line) => [line.period, line.amount]),
					[['2026-01-2', 500]]
				);
				const { claim_catalog_entry } = yield* storedQuery(t, {
					claim_catalog_entry: { limit: 10 }
				});
				assert.deepEqual(
					claim_catalog_entry.rows.map((row) => row.payroll_run_id),
					[(yield* runIds(t)).get('2026-02-1')]
				);
			}).pipe(Effect.provide(workspace({ seed, now: '2026-03-20T02:00:00.000Z' })));
		}
	);
});

describe('a ten-day schedule with a cutoff', () => {
	// with a cutoff, a part's run attends the part before it: a no-pay day keyed in that window after the part is closed is
	// that part's to take back, even when the day's calendar part is another
	const tenDay = (cutoff: number): Seed => {
		const seed = seedOf(30_000, { from: '2025-01-01', to: null });
		return {
			...seed,
			pay_group: (seed.pay_group ?? []).map((row) => ({
				...row,
				payment_schedule: {
					frequency: 'TEN_DAY',
					business_day: 'PREVIOUS',
					non_working_weekdays: [0, 6],
					short_month: 'LAST_DAY',
					pay_days: [10, 20, 31],
					pay_cutoff_day: cutoff
				}
			}))
		};
	};
	for (const [cutoff, day] of [
		[1, '2026-02-03'],
		[25, '2026-01-27']
	] as const)
		it.live(
			`cutoff ${cutoff}: a no-pay day in the attendance the first part paid is carried for that part`,
			() => {
				const seed = tenDay(cutoff);
				return Effect.gen(function* () {
					const t = yield* TestWorkspace;
					yield* pay(t, '2026-02-1');
					yield* unpaidLeave(t, day);
					yield* run(t, '2026-02-2');
					const taken = (yield* slipOf(t, '2026-02-2'))?.lines.filter(
						(line) => line.code === 'NPL'
					);
					assert.deepEqual(
						taken?.map((line) => [line.period, line.direction]),
						[['2026-02-1', 'DEDUCT']]
					);
				}).pipe(Effect.provide(workspace({ seed, now: '2026-02-15T02:00:00.000Z' })));
			}
		);
});

describe('monthly cutoff boundaries and a cancelled exit', () => {
	const CUTOFF = {
		frequency: 'MONTHLY',
		business_day: 'PREVIOUS',
		non_working_weekdays: [0, 6],
		short_month: 'LAST_DAY',
		pay_days: [31],
		pay_cutoff_day: 21
	};
	const monthly = (effective_range: {
		readonly from: string;
		readonly to: string | null;
	}): Seed => {
		const seed = pack('MY', 'Asia/Kuala_Lumpur', packTerms(30_000, 'MANUAL_LABOUR'), {}, [], []);
		return {
			...seed,
			pay_group: (seed.pay_group ?? []).map((row) => ({ ...row, payment_schedule: CUTOFF })),
			employment: (seed.employment ?? []).map((row) => ({
				...row,
				effective_range,
				...(effective_range.to === null ? {} : { ending: RESIGNED })
			})),
			contract_terms: (seed.contract_terms ?? []).map((row) => ({
				...row,
				effective_from: effective_range.from
			})),
			statutory_parameters: (seed.statutory_parameters ?? []).map((row) => ({
				...row,
				effective_from: effective_range.from
			}))
		};
	};

	it.live(
		'an entry past the cutoff belongs to the next cycle, whether the one before is a draft or closed, and a late claim across the tax year lands in January',
		() => {
			const seed = monthly({ from: '2025-11-01', to: null });
			return Effect.gen(function* () {
				const t = yield* TestWorkspace;
				const admin = yield* t.as(t.admin);
				// 2025-12-26 is in January's attendance (2025-12-21..2026-01-20): December's draft stands
				yield* run(t, '2025-12');
				const draft = yield* slipOf(t, '2025-12');
				yield* admin.act({
					'roster_entry.create': [
						{
							employment_id: STINT,
							work_date: PlainDate.make('2025-12-26'),
							shift_definition_id: idOf('shift_definition', WORK)
						}
					]
				});
				yield* settled(t);
				assert.deepEqual(yield* slipOf(t, '2025-12'), draft);
				yield* close(t, '2025-12');
				// a claim past the cutoff, once December is closed, is January's own
				yield* admin.act({
					'claim_catalog_entry.create': [
						{
							entity_id: ENTITY,
							employment_id: STINT,
							catalog_code: 'MEDICAL_CLAIM',
							quantity: '100',
							incurred_on: PlainDate.make('2025-12-22')
						}
					]
				});
				yield* pay(t, '2026-01');
				assert.deepEqual(yield* carriedFor(t, '2026-01', '2025-12'), {});
				assert.equal((yield* ownLines(t, '2026-01'))['MEDICAL_CLAIM/EMPLOYEE'], 100);

				// one keyed once January is closed too is carried for January, not December
				yield* admin.act({
					'claim_catalog_entry.create': [
						{
							entity_id: ENTITY,
							employment_id: STINT,
							catalog_code: 'MEDICAL_CLAIM',
							quantity: '150',
							incurred_on: PlainDate.make('2025-12-25')
						}
					]
				});
				yield* run(t, '2026-02');
				assert.deepEqual(
					(yield* slipOf(t, '2026-02'))?.lines
						.filter((line) => line.code === 'MEDICAL_CLAIM')
						.map((line) => [line.period, line.amount]),
					[['2026-01', 150]]
				);
			}).pipe(Effect.provide(workspace({ seed, now: '2026-02-28T02:00:00.000Z' })));
		}
	);

	it.live(
		'an exit cancelled once it is paid: the next run gives back the instalment January took past its cutoff, and takes it in February',
		() => {
			const LOAN = uuid(980);
			const REPAY = uuid(981);
			const base = monthly({ from: '2025-12-01', to: '2026-01-28' });
			const seed: Seed = {
				...base,
				loan_catalog_entry: [
					{
						id: LOAN,
						entity_id: ENTITY,
						employment_id: uuid(6),
						catalog_code: 'LOAN_RECOVERY_FESTIVE_ADVANCE',
						quantity: 600,
						repayment_period: { from: '2026-01-01', to: '2026-06-30' }
					}
				],
				loan_catalog_entry_repayment: [
					{
						id: REPAY,
						entity_id: ENTITY,
						employment_id: uuid(6),
						loan_id: LOAN,
						amount: 200,
						paid_on: '2026-01-25'
					}
				]
			};
			return Effect.gen(function* () {
				const t = yield* TestWorkspace;
				const admin = yield* t.as(t.admin);
				yield* pay(t, '2026-01');
				assert.equal(lineOf(yield* slipOf(t, '2026-01'), 'LOAN_RECOVERY_FESTIVE_ADVANCE'), 200);
				// Cancel exit so 2026-01-25 moves out of Jan's attendance (cutoff 20) into Feb's (21 Jan–20 Feb)
				const [stint] = (yield* storedQuery(t, { employment: { limit: 1 } })).employment.rows;
				assert.ok(stint !== undefined);
				yield* admin.act({
					'employment.update': [
						{
							target: stint,
							set: { effective_range: { from: PlainDate.make('2025-12-01'), to: null } }
						}
					]
				});
				yield* run(t, '2026-02');
				const feb = yield* slipOf(t, '2026-02');
				assert.deepEqual(
					feb?.lines
						.filter((line) => line.code === 'LOAN_RECOVERY_FESTIVE_ADVANCE')
						.map((line) => [line.period ?? null, line.direction, line.amount]),
					[
						[null, 'DEDUCT', 200],
						['2026-01', 'ADD', 200]
					]
				);
			}).pipe(Effect.provide(workspace({ seed, now: '2026-02-28T02:00:00.000Z' })));
		}
	);
});
