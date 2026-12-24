// A company's payrolls. A run pays one pay group: its people, its schedule, its own order of cycles and its own
// capture of the stints it paid. The synthetic rule set is only the fixture; nothing here reads an amount.
import assert from 'node:assert/strict';
import { describe, it } from '@effect/vitest';
import { PlainDate, type Id } from '@norbital-ai/fuselage';
import { TestWorkspace, type Kit } from '@norbital-ai/fuselage-cli/test';
import { Effect, Schema } from 'effect';
import { cycleOf, payDateOf } from '../../src/data/model/payroll_run/service/pay_cycle.ts';
import { PayslipBreakdown } from '../../src/data/model/payroll_run/service/payslip_breakdown.ts';
import { idOf } from '../../src/lib/reads.ts';
import {
	ENTITY,
	PAY_GROUP,
	lawWith,
	pack,
	uuid,
	workspace,
	storedQuery,
	keyOf,
	current,
	packTerms,
	withSecond,
	withSister,
	endStint
} from '../kit.ts';
import { closed, settled } from '../pay_kit.ts';

const NOW = '2026-03-20T02:00:00.000Z';
const A = idOf('pay_group', PAY_GROUP);
const B = idOf('pay_group', uuid(808));
const FIRST = idOf('employment', uuid(6));
const SECOND = idOf('employment', uuid(906));
const SISTER_GROUP = idOf('pay_group', uuid(908));
const MONTHLY = {
	frequency: 'MONTHLY',
	business_day: 'PREVIOUS',
	non_working_weekdays: [0, 6],
	short_month: 'LAST_DAY',
	pay_cutoff_day: 1,
	pay_days: [25]
};
const SEMI_MONTHLY = {
	frequency: 'SEMI_MONTHLY',
	business_day: 'PREVIOUS',
	non_working_weekdays: [0, 6],
	short_month: 'LAST_DAY',
	pay_cutoff_day: 1,
	pay_days: [15, 31]
};

const base = () => pack('ZZ', 'Asia/Kuala_Lumpur', packTerms(2800, 'MANUAL_LABOUR'), {}, [], []);
type Seed = ReturnType<typeof base>;
/** One company, two payrolls: the first person is paid in A (Monthly), the second in B (Executives). */
const twoGroups = (schedule: typeof MONTHLY = MONTHLY): Seed => {
	const seed = withSecond(base());
	const [group] = seed.pay_group ?? [];
	assert.ok(group !== undefined);
	return {
		...seed,
		pay_group: [
			{ ...group, payment_schedule: MONTHLY },
			{ ...group, id: B, name: 'Executives', payment_schedule: schedule }
		],
		contract_terms: (seed.contract_terms ?? []).map((row) =>
			row.employment_id === SECOND ? { ...row, pay_group_id: B } : row
		)
	};
};

const run = (t: Kit, group: Id<'pay_group'> | null, period: string) =>
	t
		.as(t.admin)
		.pipe(
			Effect.flatMap((caller) =>
				caller.act({
					'payroll_run.create': [
						{
							entity_id: ENTITY,
							...(group === null ? {} : { pay_group_id: group }),
							period,
							kind: 'ON_CYCLE'
						}
					]
				})
			)
		)
		.pipe(Effect.andThen(settled(t)));
/** A group's run of a period, closed. */
const pay = (t: Kit, group: Id<'pay_group'>, period: string) =>
	Effect.gen(function* () {
		yield* run(t, group, period);
		yield* closed(t, yield* runOf(t, group, period));
	});
const runs = (t: Kit) =>
	storedQuery(t, { payroll_run: { limit: 100 } }).pipe(
		Effect.map((got) =>
			[...got.payroll_run.rows].sort((a, b) =>
				`${a.period} ${a.pay_group_id}`.localeCompare(`${b.period} ${b.pay_group_id}`)
			)
		)
	);
const runOf = (t: Kit, group: Id<'pay_group'>, period: string) =>
	runs(t).pipe(
		Effect.map((rows) => {
			const ran = rows.find((row) => row.pay_group_id === group && row.period === period);
			assert.ok(ran !== undefined, `${period} did not run`);
			return ran;
		})
	);
const slips = (t: Kit) =>
	storedQuery(t, { payslip: { limit: 100 } }).pipe(Effect.map((got) => got.payslip.rows));
/** The stints a group's run of a period pays. */
const paidBy = (t: Kit, group: Id<'pay_group'>, period: string) =>
	Effect.gen(function* () {
		const ran = yield* runOf(t, group, period);
		return (yield* slips(t))
			.filter((slip) => slip.payroll_run_id === ran.id)
			.map((slip) => slip.employment_id)
			.sort();
	});
const failures = (t: Kit) =>
	storedQuery(t, { obligation: { limit: 500 } }).pipe(
		Effect.map(({ obligation }) =>
			obligation.rows.map((row) => row.title).filter((title) => /failed/i.test(title))
		)
	);
/** A change of terms from the first of a month: the group that pays the person, or none (their group taken away). */
const moveTo = (t: Kit, from: string, group: Id<'pay_group'> | null) =>
	t.as(t.admin).pipe(
		Effect.flatMap((caller) =>
			caller.act({
				'contract_terms.create': [
					{
						employment_id: FIRST,
						effective_from: PlainDate.unsafe(from),
						...(group === null ? { clears: ['pay_group_id'] } : { pay_group_id: group })
					}
				]
			})
		)
	);
/** The terms rows dated a day. */
const termsFrom = (t: Kit, from: string) =>
	storedQuery(t, {
		contract_terms: { where: { effective_from: { eq: PlainDate.unsafe(from) } }, limit: 10 }
	}).pipe(Effect.map(({ contract_terms }) => contract_terms.rows));
/** A stint given its last day. */
const end = (t: Kit, stint: Id<'employment'>, to: string) => endStint(t, to, undefined, stint);

describe('a run pays one pay group', () => {
	it.live('only the people in it, and the other group’s same period still runs', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			yield* run(t, A, '2026-02');
			assert.deepEqual(yield* paidBy(t, A, '2026-02'), [FIRST]);
			assert.equal((yield* slips(t)).length, 1);
			yield* run(t, B, '2026-02');
			assert.deepEqual(yield* paidBy(t, B, '2026-02'), [SECOND]);
			// one payslip a person for the month, and no effect of the second run tripped over the first's
			assert.equal((yield* slips(t)).length, 2);
			assert.deepEqual(yield* failures(t), []);
		}).pipe(Effect.provide(workspace({ seed: twoGroups(), now: NOW })))
	);

	it.live('with two groups and none named it is refused, and naming one is the way out', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			assert.equal(
				keyOf(yield* Effect.flip(run(t, null, '2026-02'))),
				'errors.payroll_run_choose_group'
			);
			assert.equal((yield* runs(t)).length, 0);
			yield* run(t, A, '2026-02');
			assert.equal((yield* runs(t))[0]?.pay_group_id, A);
		}).pipe(Effect.provide(workspace({ seed: twoGroups(), now: NOW })))
	);

	it.live('a group of another company is refused', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			assert.equal(
				keyOf(yield* Effect.flip(run(t, SISTER_GROUP, '2026-02'))),
				'errors.payroll_run_group_other_company'
			);
			assert.equal((yield* runs(t)).length, 0);
		}).pipe(Effect.provide(workspace({ seed: withSister(twoGroups()), now: NOW })))
	);

	it.live('the same group and period twice: the second is refused and moves nothing', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			yield* run(t, A, '2026-02');
			assert.match(String(yield* Effect.flip(run(t, A, '2026-02'))), /already has this/);
			assert.equal((yield* runs(t)).length, 1);
			assert.equal((yield* slips(t)).length, 1);
			// the refusal wedged nothing: the other payroll of the month still runs
			yield* run(t, B, '2026-02');
			assert.deepEqual(yield* paidBy(t, B, '2026-02'), [SECOND]);
		}).pipe(Effect.provide(workspace({ seed: twoGroups(), now: NOW })))
	);

	it.live('“a later cycle is closed” is each group’s own order', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			yield* pay(t, A, '2026-02');
			// B never ran February, so its January is not behind anything
			yield* run(t, B, '2026-01');
			assert.deepEqual(yield* paidBy(t, B, '2026-01'), [SECOND]);
			assert.match(
				String(yield* Effect.flip(run(t, A, '2026-01'))),
				/2026-02 is closed, so 2026-01 can no longer have a run/
			);
			assert.equal((yield* runs(t)).length, 2);
		}).pipe(Effect.provide(workspace({ seed: twoGroups(), now: NOW })))
	);
});

it.live(
	'keeps one employer filing across paid groups and opens a new one in the next period',
	() => {
		const key = "occurrence_key(['FUND', ctx.entry.entity_id, ctx.entry.period])";
		const seed = lawWith(twoGroups(), {
			registered_effect: {
				FUND_FILING: {
					name: 'File contributions',
					description: 'Reconcile contributions across every paid group for the period.',
					lookup: {},
					source_collection: 'payroll_run',
					events: ['update'],
					target_collection: 'obligation',
					target_action: 'create',
					reads: {
						obligation: {
							where: { occurrence_key: { eq: { var: key } } },
							fields: ['occurrence_key'],
							limit: 1
						},
						payslip: {
							where: { payroll_run_id: { eq: { var: 'ctx.entry.id' } } },
							fields: ['breakdown'],
							limit: 10000
						}
					},
					condition: `if (ctx.entry.state !== 'CLOSED' || ctx.reads.obligation.length > 0) return false;
						return ctx.reads.payslip.some(slip => get(slip.breakdown, 'statutory', [])
							.some(row => row.code === 'FUND' && row.employee > 0));`,
					effects: `return [{
						entity_id: ctx.entry.entity_id,
						title: 'File contributions for ' + ctx.entry.period,
						due_on: ctx.entry.pay_date,
						occurrence_key: ${key}
					}];`
				}
			}
		});
		return Effect.gen(function* () {
			const t = yield* TestWorkspace;
			const filings = () =>
				storedQuery(t, { obligation: { limit: 20 } }).pipe(
					Effect.map(({ obligation }) =>
						obligation.rows.filter((r) => r.title.startsWith('File contributions for '))
					)
				);
			for (const period of ['2026-02', '2026-03']) {
				const before = yield* filings();
				let first: (typeof before)[number] | undefined;
				for (const group of [A, B]) {
					yield* run(t, group, period);
					if (group === A) assert.deepEqual(yield* filings(), before);
					yield* closed(t, yield* runOf(t, group, period));
					const rows = yield* filings();
					assert.equal(rows.length, before.length + 1);
					const current = rows.find((r) => r.title === 'File contributions for ' + period);
					assert.ok(current);
					assert.equal(current.employee_id, null);
					assert.equal(current.employment_id, null);
					if (group === A) first = current;
					else assert.deepEqual(current, first);
				}
			}
		}).pipe(Effect.provide(workspace({ seed, now: NOW })));
	}
);

describe('two schedules in one company', () => {
	it.live('each group runs its own cycles, with its own coverage and pay date', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			// a cycle is a cycle of the group named, not of the company
			assert.match(
				String(yield* Effect.flip(run(t, B, '2026-02'))),
				/2026-02 is not a pay cycle of Executives/
			);
			assert.match(
				String(yield* Effect.flip(run(t, A, '2026-02-1'))),
				/2026-02-1 is not a pay cycle of Monthly/
			);
			yield* run(t, A, '2026-02');
			yield* run(t, B, '2026-02-1');
			yield* run(t, B, '2026-02-2');
			const ran = yield* runs(t);
			assert.deepEqual(
				ran.map((row) => ({
					group: row.pay_group_id,
					period: row.period,
					from: String(row.salary_coverage.from),
					to: String(row.salary_coverage.to),
					pay_date: String(row.pay_date)
				})),
				[
					{ group: A, period: '2026-02', schedule: MONTHLY },
					{ group: B, period: '2026-02-1', schedule: SEMI_MONTHLY },
					{ group: B, period: '2026-02-2', schedule: SEMI_MONTHLY }
				].map(({ group, period, schedule }) => ({
					group,
					period,
					from: cycleOf(schedule, period)?.from,
					to: cycleOf(schedule, period)?.to,
					pay_date: String(payDateOf(schedule, period))
				}))
			);
			assert.deepEqual(yield* paidBy(t, A, '2026-02'), [FIRST]);
			assert.deepEqual(yield* paidBy(t, B, '2026-02-1'), [SECOND]);
			assert.deepEqual(yield* paidBy(t, B, '2026-02-2'), [SECOND]);
			assert.deepEqual(yield* failures(t), []);
		}).pipe(Effect.provide(workspace({ seed: twoGroups(SEMI_MONTHLY), now: NOW })))
	);

	// Break-it: HR changes a payroll's frequency under a month's draft. The new schedule's cycle keys are new, so neither
	// the one-run-a-period rule nor “a later cycle is closed” (`payroll_run` create, `entry.period > row.period`) sees that
	// the month's days have a run.
	it.live('a group rescheduled after it ran cannot pay the same days again', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			yield* run(t, A, '2026-02');
			const rescheduled = yield* Effect.result(
				Effect.all([t.as(t.admin), current(t, 'pay_group', A)]).pipe(
					Effect.flatMap(([caller, target]) =>
						caller.act({
							'pay_group.update': [
								{
									target,
									set: {
										payment_schedule: {
											...SEMI_MONTHLY,
											frequency: 'SEMI_MONTHLY',
											business_day: 'PREVIOUS',
											short_month: 'LAST_DAY'
										}
									}
								}
							]
						})
					)
				)
			);
			const again = yield* Effect.result(run(t, A, '2026-02-1'));
			const covering = (yield* runs(t)).filter(
				(row) => row.pay_group_id === A && String(row.salary_coverage.from) === '2026-02-01'
			);
			assert.equal(
				covering.length,
				1,
				`1–15 February was paid again: reschedule ${rescheduled._tag}, second run ${again._tag}`
			);
			assert.equal((yield* slips(t)).length, 1);
		}).pipe(Effect.provide(workspace({ seed: twoGroups(), now: NOW })))
	);

	it.live(
		'a group with a closed run keeps its frequency; its name and the rest of its schedule are corrected',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				yield* pay(t, A, '2026-02');
				const refused = yield* Effect.flip(
					Effect.all([t.as(t.admin), current(t, 'pay_group', A)]).pipe(
						Effect.flatMap(([caller, target]) =>
							caller.act({
								'pay_group.update': [
									{
										target,
										set: {
											payment_schedule: {
												...SEMI_MONTHLY,
												frequency: 'SEMI_MONTHLY',
												business_day: 'PREVIOUS',
												short_month: 'LAST_DAY'
											}
										}
									}
								]
							})
						)
					)
				);
				assert.equal(keyOf(refused), 'errors.pay_group_paid_schedule');
				yield* (yield* t.as(t.admin)).act({
					'pay_group.update': [
						{
							target: yield* current(t, 'pay_group', A),
							set: {
								name: 'Monthly staff',
								payment_schedule: {
									...MONTHLY,
									frequency: 'MONTHLY',
									business_day: 'PREVIOUS',
									short_month: 'LAST_DAY',
									pay_days: [28],
									pay_cutoff_day: 16,
									non_working_weekdays: [0]
								}
							}
						}
					]
				});
				const { pay_group } = yield* storedQuery(t, {
					pay_group: { where: { id: { eq: A } }, limit: 1 }
				});
				assert.equal(pay_group.rows[0]?.name, 'Monthly staff');
			}).pipe(Effect.provide(workspace({ seed: twoGroups(), now: NOW })))
	);
});

describe('a group whose every weekday is non-working, with its pay day moved off them', () => {
	const NO_WORKING_DAY = { ...MONTHLY, non_working_weekdays: [0, 1, 2, 3, 4, 5, 6] };
	const schedule = {
		...NO_WORKING_DAY,
		frequency: 'MONTHLY',
		business_day: 'PREVIOUS',
		short_month: 'LAST_DAY'
	} as const;

	it.live('is refused when saved', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			const caller = yield* t.as(t.admin);
			const created = yield* Effect.flip(
				caller.act({
					'pay_group.create': [
						{ entity_id: ENTITY, name: 'Never paid', payment_schedule: schedule }
					]
				})
			);
			assert.equal(keyOf(created), 'errors.pay_group_no_pay_day');
			const updated = yield* Effect.flip(
				current(t, 'pay_group', A).pipe(
					Effect.flatMap((target) =>
						caller.act({ 'pay_group.update': [{ target, set: { payment_schedule: schedule } }] })
					)
				)
			);
			assert.equal(keyOf(updated), 'errors.pay_group_no_pay_day');
		}).pipe(Effect.provide(workspace({ seed: twoGroups(), now: NOW })))
	);

	it.live('saved before that was refused, runs no cycle', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			assert.equal(keyOf(yield* Effect.flip(run(t, B, '2026-02'))), 'errors.pay_group_no_pay_day');
			assert.equal((yield* runs(t)).length, 0);
		}).pipe(Effect.provide(workspace({ seed: twoGroups(NO_WORKING_DAY), now: NOW })))
	);
});

describe('a person’s terms and their pay group', () => {
	it.live('cannot name a group of another company', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			const refused = yield* Effect.flip(moveTo(t, '2026-04-01', SISTER_GROUP));
			assert.equal(keyOf(refused), 'errors.contract_terms_pay_group_other_company');
			assert.deepEqual(yield* termsFrom(t, '2026-04-01'), []);
		}).pipe(Effect.provide(workspace({ seed: withSister(twoGroups()), now: NOW })))
	);

	it.live('a change may not leave the person in no group; naming one moves them', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			assert.equal(
				keyOf(yield* Effect.flip(moveTo(t, '2026-04-01', null))),
				'errors.contract_terms_choose_pay_group'
			);
			assert.deepEqual(yield* termsFrom(t, '2026-04-01'), []);
			// the way out the refusal names
			yield* moveTo(t, '2026-04-01', B);
			assert.deepEqual(
				(yield* termsFrom(t, '2026-04-01')).map((row) => row.pay_group_id),
				[B]
			);
		}).pipe(Effect.provide(workspace({ seed: twoGroups(), now: NOW })))
	);

	it.live('a draft holds nobody: a stint ended under A’s run moves A’s payslip, not B’s', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			yield* run(t, A, '2026-02');
			yield* run(t, B, '2026-02');
			const netOf = (stint: Id<'employment'>) =>
				slips(t).pipe(
					Effect.map((rows) => rows.find((slip) => slip.employment_id === stint)?.net_pay)
				);
			const [first, second] = [Number(yield* netOf(FIRST)), Number(yield* netOf(SECOND))];
			yield* end(t, FIRST, '2026-02-13');
			yield* settled(t);
			assert.deepEqual(yield* paidBy(t, A, '2026-02'), [FIRST]);
			assert.ok(Number(yield* netOf(FIRST)) < first);
			assert.equal(Number(yield* netOf(SECOND)), second);
		}).pipe(Effect.provide(workspace({ seed: twoGroups(), now: NOW })))
	);

	// Break-it: is the person paid twice, or never?
	it.live('moved to B under A’s draft: the draft lets them go, and B pays them once a month', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			yield* run(t, A, '2026-02');
			assert.deepEqual(yield* paidBy(t, A, '2026-02'), [FIRST]);
			yield* moveTo(t, '2026-02-01', B);
			yield* settled(t);
			assert.deepEqual(yield* paidBy(t, A, '2026-02'), []);
			yield* pay(t, B, '2026-02');
			assert.deepEqual(yield* paidBy(t, B, '2026-02'), [FIRST, SECOND].sort());
			yield* closed(t, yield* runOf(t, A, '2026-02'));
			yield* run(t, B, '2026-03');
			assert.deepEqual(yield* paidBy(t, B, '2026-03'), [FIRST, SECOND].sort());
			const periodOf = new Map((yield* runs(t)).map((row) => [row.id, row.period]));
			const theirs = (yield* slips(t))
				.filter((slip) => slip.employee_id === uuid(4))
				.map((slip) => periodOf.get(slip.payroll_run_id))
				.sort();
			assert.deepEqual(theirs, ['2026-02', '2026-03']);
		}).pipe(Effect.provide(workspace({ seed: twoGroups(), now: NOW })))
	);
});

describe('an off-cycle run and the pay groups', () => {
	const seed = twoGroups();
	const offCycle = (t: Kit, group: Id<'pay_group'>, entry: Id<'adhoc_catalog_entry'>) =>
		Effect.all([t.as(t.admin), current(t, 'adhoc_catalog_entry', entry)])
			.pipe(
				Effect.flatMap(([caller, adhoc]) =>
					caller.act({
						'payroll_run.create': [
							{
								entity_id: ENTITY,
								pay_group_id: group,
								period: '2026-02',
								kind: 'OFF_CYCLE',
								adhoc: [adhoc]
							}
						]
					})
				)
			)
			.pipe(Effect.andThen(settled(t)));
	const bonuses = (t: Kit) =>
		slips(t).pipe(
			Effect.map((rows) =>
				rows.flatMap((slip) =>
					Schema.decodeUnknownSync(PayslipBreakdown)(slip.breakdown)
						.lines.filter((line) => line.code === 'BONUS')
						.map(() => slip.employment_id)
				)
			)
		);

	// Break-it: the entry is of a person the named group does not pay.
	it.live(
		'naming an entry of a person in the other group is refused; their group pays it once',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				yield* (yield* t.as(t.admin)).act({
					'adhoc_catalog_entry.create': [
						{
							entity_id: ENTITY,
							employment_id: SECOND,
							catalog_code: 'BONUS',
							description: 'Bonus',
							quantity: '500',
							incurred_on: PlainDate.make('2026-02-10')
						}
					]
				});
				const [entry] = (yield* storedQuery(t, { adhoc_catalog_entry: { limit: 1 } }))
					.adhoc_catalog_entry.rows;
				assert.ok(entry !== undefined);
				const refused = yield* Effect.flip(offCycle(t, A, entry.id));
				assert.equal((yield* runs(t)).length, 0);
				const [waiting] = (yield* storedQuery(t, { adhoc_catalog_entry: { limit: 1 } }))
					.adhoc_catalog_entry.rows;
				assert.equal(waiting?.payroll_run_id, null);
				// the way out: the run of the group that pays them
				yield* offCycle(t, B, entry.id);
				assert.deepEqual(yield* bonuses(t), [SECOND]);
				// the person is employed all month, so “not employed in its period … their last day” would send HR nowhere
				assert.match(String(refused), /pay group/i);
			}).pipe(Effect.provide(workspace({ seed, now: '2026-02-20T02:00:00.000Z' })))
	);
});
