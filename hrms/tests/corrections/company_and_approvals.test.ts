// What reaches a paid period besides a person's own entries: a holiday or a shift the company corrects, and a change
// that waits for approval. Each goes through the models' own acts.
import assert from 'node:assert/strict';
import { describe, it } from '@effect/vitest';
import { Instant, PlainDate } from '@norbital-ai/fuselage';
import { TestWorkspace, type Kit } from '@norbital-ai/fuselage-cli/test';
import { Effect, Predicate } from 'effect';
import { shiftUsers } from '../../src/data/model/payroll_run/service/amendments.ts';
import { idOf, type Reader } from '../../src/lib/reads.ts';
import { amendments, carriedFor, dropped, pay, rostered, run } from '../amendment_kit.ts';
import {
	ENTITY,
	REST,
	WORK,
	current,
	leaveCreate,
	pack,
	uuid,
	wholeDays,
	workspace,
	storedQuery,
	storedReader,
	withSecond,
	withLead
} from '../kit.ts';

const NOW = '2026-03-20T02:00:00.000Z';
const MONTHS = ['2026-02', '2026-03'];
const base = () => rostered(MONTHS);
type Seed = ReturnType<typeof base>;
const FIRST = idOf('employment', uuid(6));
const SECOND = uuid(906);
const DAY = '2026-02-10';

/** A second person in the same company, on the same roster. */
const twoPeople = (): Seed => withSecond(base(), true);
const OTHER = uuid(950);
const OTHER_GROUP = uuid(951);
/** The second person works for a sister company with its own payroll. */
const twoCompanies = (months: readonly string[]): Seed => {
	const from = withSecond(rostered(months), true);
	const [company] = from.entity ?? [];
	const [change] = from.entity_change ?? [];
	const [group] = from.pay_group ?? [];
	assert.ok(company !== undefined && change !== undefined && group !== undefined);
	return {
		...from,
		entity: [...(from.entity ?? []), { ...company, id: OTHER, code: 'E2', name: 'Sister' }],
		entity_change: [...(from.entity_change ?? []), { ...change, id: uuid(952), entity_id: OTHER }],
		pay_group: [...(from.pay_group ?? []), { ...group, id: OTHER_GROUP, entity_id: OTHER }],
		employment: (from.employment ?? []).map((row) =>
			row.id === SECOND ? { ...row, entity_id: OTHER } : row
		),
		contract_terms: (from.contract_terms ?? []).map((row) =>
			row.employment_id === SECOND ? { ...row, pay_group_id: OTHER_GROUP } : row
		)
	};
};
const holiday = (entity: string, date: string) => ({
	entity_id: idOf('entity', entity),
	date: PlainDate.unsafe(date),
	name: `Declared ${date}`,
	kind: 'PUBLIC_HOLIDAY' as const,
	given_to: 'EVERYONE' as const,
	published_at: Instant.make('2026-03-19T00:00:00.000Z')
});
/** The open amendment rows as `person period`. */
const opened = (t: Kit) =>
	amendments(t).pipe(
		Effect.map((rows) => rows.map((row) => `${String(row.employee_id)} ${row.period}`).toSorted())
	);
const overtimeKeyed = (t: Kit, date: string) =>
	Effect.gen(function* () {
		const { roster_entry } = yield* storedQuery(t, {
			roster_entry: {
				where: { work_date: { eq: PlainDate.unsafe(date) }, employment_id: { eq: FIRST } },
				limit: 1
			}
		});
		const [day] = roster_entry.rows;
		assert.ok(day !== undefined);
		yield* t.as(t.admin).pipe(
			Effect.andThen((caller) =>
				caller.act({
					'roster_entry.update': [
						{
							target: day,
							set: {
								actual_worked_intervals: [
									{
										start: Instant.unsafe(`${date}T00:00:00.000Z`),
										end: Instant.unsafe(`${date}T10:00:00.000Z`)
									}
								],
								planned_overtime_intervals: [
									{
										start: Instant.unsafe(`${date}T08:00:00.000Z`),
										end: Instant.unsafe(`${date}T10:00:00.000Z`)
									}
								]
							}
						}
					]
				})
			)
		);
		yield* t.run_due();
	});

describe('what the company corrects', () => {
	it.live('a holiday published in a paid month amends everyone the company paid for it', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			yield* pay(t, '2026-02');
			yield* t.as(t.admin).pipe(
				Effect.andThen((caller) =>
					caller.act({
						'holiday.create': [
							{
								entity_id: ENTITY,
								date: PlainDate.make(DAY),
								name: 'Declared late',
								kind: 'PUBLIC_HOLIDAY',
								given_to: 'EVERYONE',
								published_at: Instant.make('2026-03-19T00:00:00.000Z')
							}
						]
					})
				)
			);
			yield* t.run_due();
			const open = yield* amendments(t);
			assert.deepEqual(
				open.map((row) => row.period),
				['2026-02', '2026-02']
			);
			assert.deepEqual(
				open.map((row) => String(row.employee_id)).toSorted(),
				[uuid(4), uuid(904)].toSorted()
			);
			yield* run(t, '2026-03');
			for (const employee of [uuid(4), uuid(904)])
				assert.ok(
					Object.keys(yield* carriedFor(t, '2026-03', '2026-02', employee)).length > 0,
					'each person is carried the holiday they worked'
				);
			// renaming it moves nobody's pay: with the run paid and its rows taken, none opens
			const march = yield* storedQuery(t, {
				payroll_run: { where: { period: { eq: '2026-03' } }, limit: 1 }
			});
			const { holiday } = yield* storedQuery(t, {
				holiday: { where: { name: { eq: 'Declared late' } }, limit: 1 }
			});
			const [ran] = march.payroll_run.rows;
			const [declared] = holiday.rows;
			assert.ok(ran !== undefined && declared !== undefined);
			const admin = yield* t.as(t.admin);
			yield* admin.act({ 'payroll_run.update': [{ target: ran, set: { state: 'PAID' } }] });
			yield* t.run_due();
			yield* admin.act({
				'holiday.update': [{ target: declared, set: { name: 'Declared late, renamed' } }]
			});
			yield* t.run_due();
			assert.deepEqual(
				(yield* amendments(t)).filter((row) => row.payroll_run_id === null),
				[]
			);
		}).pipe(Effect.provide(workspace({ seed: twoPeople(), now: NOW })))
	);

	it.live('a draft holiday in a paid month amends nobody until it is published', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			yield* pay(t, '2026-02');
			const admin = yield* t.as(t.admin);
			yield* admin.act({
				'holiday.create': [
					{
						entity_id: ENTITY,
						date: PlainDate.make(DAY),
						name: 'Drafted',
						kind: 'PUBLIC_HOLIDAY',
						given_to: 'EVERYONE'
					}
				]
			});
			yield* t.run_due();
			assert.deepEqual(yield* amendments(t), []);
			const { holiday } = yield* storedQuery(t, {
				holiday: { where: { name: { eq: 'Drafted' } }, limit: 1 }
			});
			const [draft] = holiday.rows;
			assert.ok(draft !== undefined);
			yield* admin.act({
				'holiday.update': [
					{
						target: draft,
						set: {
							published_at: Instant.make('2026-03-19T00:00:00.000Z')
						}
					}
				]
			});
			yield* t.run_due();
			assert.deepEqual(
				(yield* amendments(t)).map((row) => String(row.employee_id)).toSorted(),
				[uuid(4), uuid(904)].toSorted()
			);
		}).pipe(Effect.provide(workspace({ seed: twoPeople(), now: NOW })))
	);

	it.live('holidays of two companies saved together amend each company for its own day', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			for (const period of ['2026-01', '2026-02']) {
				yield* pay(t, period);
				yield* pay(t, period, OTHER_GROUP, OTHER);
			}
			yield* (yield* t.as(t.admin)).act({
				'holiday.create': [holiday(ENTITY, '2026-01-13'), holiday(OTHER, DAY)]
			});
			yield* t.run_due();
			assert.deepEqual(yield* opened(t), [`${uuid(4)} 2026-01`, `${uuid(904)} 2026-02`].toSorted());
		}).pipe(
			Effect.provide(workspace({ seed: twoCompanies(['2026-01', '2026-02', '2026-03']), now: NOW }))
		)
	);

	it.live('a holiday moved to another company amends that company too', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			const admin = yield* t.as(t.admin);
			yield* admin.act({ 'holiday.create': [holiday(ENTITY, DAY)] });
			yield* pay(t, '2026-02');
			yield* pay(t, '2026-02', OTHER_GROUP, OTHER);
			const [declared] = (yield* storedQuery(t, { holiday: { limit: 1 } })).holiday.rows;
			assert.ok(declared !== undefined);
			yield* admin.act({
				'holiday.update': [{ target: declared, set: { entity_id: idOf('entity', OTHER) } }]
			});
			yield* t.run_due();
			assert.deepEqual(yield* opened(t), [`${uuid(4)} 2026-02`, `${uuid(904)} 2026-02`].toSorted());
		}).pipe(Effect.provide(workspace({ seed: twoCompanies(MONTHS), now: NOW })))
	);

	it.live('work events for the company and for one person, saved together, amend both', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			yield* pay(t, '2026-01');
			yield* pay(t, '2026-02');
			const event = { entity_id: ENTITY, catalog_code: 'EMPLOYER_SHUTDOWN' };
			yield* (yield* t.as(t.admin)).act({
				'work_event.create': [
					{ ...event, from: PlainDate.make(DAY), to: PlainDate.make(DAY) },
					{
						...event,
						from: PlainDate.make('2026-01-13'),
						to: PlainDate.make('2026-01-13'),
						employment_id: FIRST
					}
				]
			});
			yield* t.run_due();
			assert.deepEqual(
				yield* opened(t),
				[`${uuid(4)} 2026-01`, `${uuid(4)} 2026-02`, `${uuid(904)} 2026-02`].toSorted()
			);
		}).pipe(
			Effect.provide(
				workspace({
					seed: withSecond(rostered(['2026-01', '2026-02', '2026-03']), true),
					now: NOW
				})
			)
		)
	);

	it.live('a shift paid days used is edited, and the paid period is worked out again', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			yield* pay(t, '2026-02');
			const [shift] = (yield* storedQuery(t, {
				shift_definition: { where: { id: { eq: idOf('shift_definition', WORK) } }, limit: 1 }
			})).shift_definition.rows;
			assert.ok(shift !== undefined);
			const admin = yield* t.as(t.admin);
			yield* admin.act({
				'shift_definition.update': [
					{
						target: shift,
						set: {
							variant: { day_type: 'WORK', ends_next_day: false, breaks: [], untimed_hours: 9 }
						}
					}
				]
			});
			const { pay_amendment } = yield* storedQuery(t, {
				pay_amendment: { where: { payroll_run_id: { is_null: true } }, limit: 100 }
			});
			assert.ok(pay_amendment.rows.some((row) => row.period === '2026-02'));
		}).pipe(Effect.provide(workspace({ seed: base(), now: NOW })))
	);

	it.live('a busy shift’s paid days are read to the last page: an edit reaches every one', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			yield* pay(t, '2026-02');
			const stored = storedReader(t);
			let pages = 0;
			// the write's own read of them, at five roster days a page
			const paged: Reader = (request) => {
				if (
					Predicate.hasProperty(request, 'roster_entry') &&
					Predicate.isObject(request.roster_entry)
				) {
					Reflect.set(request.roster_entry, 'limit', 5);
					pages += 1;
				}
				return stored(request);
			};
			const touched = yield* shiftUsers(paged, [
				{ id: idOf('shift_definition', WORK), entity_id: ENTITY }
			]);
			const { roster_entry } = yield* storedQuery(t, {
				roster_entry: {
					where: {
						payroll_run_id: { is_null: false },
						shift_definition_id: { eq: idOf('shift_definition', WORK) }
					},
					limit: 100
				}
			});
			const days = roster_entry.rows.map((row) => String(row.work_date)).toSorted();
			assert.ok(days.length > 10 && pages > 2, `${days.length} days on ${pages} pages`);
			assert.deepEqual(touched.map((row) => row.from).toSorted(), days);
		}).pipe(Effect.provide(workspace({ seed: twoPeople(), now: NOW })))
	);

	it.live(
		'a shift pattern someone follows is edited after pay, and their paid period is worked out again',
		() => {
			const PATTERN = idOf('shift_pattern', uuid(909));
			const work = idOf('shift_definition', WORK);
			const rest = idOf('shift_definition', REST);
			const days = (saturday: typeof work) => ({
				week_start: 'MONDAY' as const,
				days: {
					MONDAY: work,
					TUESDAY: work,
					WEDNESDAY: work,
					THURSDAY: work,
					FRIDAY: work,
					SATURDAY: saturday,
					SUNDAY: rest
				}
			});
			const seed = base();
			const followed = {
				...seed,
				shift_pattern: [
					{
						id: PATTERN,
						entity_id: ENTITY,
						code: 'WEEK',
						// no date range: a weekly pattern needs none
						pattern: days(rest)
					}
				],
				contract_terms: (seed.contract_terms ?? []).map((row) => ({
					...row,
					shift_pattern_id: PATTERN
				}))
			};
			return Effect.gen(function* () {
				const t = yield* TestWorkspace;
				yield* pay(t, '2026-02');
				assert.deepEqual(yield* amendments(t), []);
				yield* (yield* t.as(t.admin)).act({
					'shift_pattern.update': [
						{ target: yield* current(t, 'shift_pattern', PATTERN), set: { pattern: days(work) } }
					]
				});
				assert.deepEqual(
					(yield* amendments(t)).map((row) => row.period),
					['2026-02']
				);
			}).pipe(Effect.provide(workspace({ seed: followed, now: NOW })));
		}
	);
});

describe('a change that waits for approval', () => {
	// the employee team's manager
	const seed = (): Seed => withLead(base());
	const claimed = (t: Kit, quantity: number) =>
		t
			.as(t.member(['employee'], { id: uuid(3), teams: ['employee'] }))
			.pipe(
				Effect.andThen((caller) =>
					caller.act({
						'claim_catalog_entry.create': [
							{
								entity_id: ENTITY,
								employment_id: FIRST,
								catalog_code: 'MEDICAL_CLAIM',
								quantity: String(quantity),
								incurred_on: PlainDate.make(DAY)
							}
						]
					})
				)
			)
			.pipe(
				Effect.map((asked) => {
					assert.ok(asked.kind === 'pending_approval');
					return asked.request_id;
				})
			);

	it.live('its amendment row is written by the approving decision, not by the request', () => {
		const from = seed();
		return Effect.gen(function* () {
			const t = yield* TestWorkspace;
			const lead = yield* t.as(yield* t.sign_in('lead@example.test'));
			yield* pay(t, '2026-02');
			const request = yield* claimed(t, 50);
			assert.deepEqual(yield* amendments(t), [], 'a request amends nothing');
			yield* lead.approvals.decide(request, { decision: 'approve' });
			yield* t.run_due();
			const open = yield* amendments(t);
			assert.equal(open.length, 1);
			assert.equal(open[0]?.period, '2026-02');
			yield* run(t, '2026-03');
			assert.deepEqual(yield* carriedFor(t, '2026-03', '2026-02'), {
				'MEDICAL_CLAIM/EMPLOYEE': 50
			});
		}).pipe(Effect.provide(workspace({ seed: from, now: NOW })));
	});

	it.live('a rejected request leaves no row', () => {
		const from = seed();
		return Effect.gen(function* () {
			const t = yield* TestWorkspace;
			const lead = yield* t.as(yield* t.sign_in('lead@example.test'));
			yield* pay(t, '2026-02');
			const request = yield* claimed(t, 50);
			yield* lead.approvals.decide(request, { decision: 'reject', reason: 'No receipt' });
			yield* t.run_due();
			assert.deepEqual(yield* amendments(t), []);
		}).pipe(Effect.provide(workspace({ seed: from, now: NOW })));
	});

	it.live('a request dated under an unpaid run is refused at once', () => {
		const from = seed();
		return Effect.gen(function* () {
			const t = yield* TestWorkspace;
			yield* pay(t, '2026-02');
			yield* run(t, '2026-03');
			assert.match(
				String(yield* Effect.flip(claimed(t, 50))),
				/holds this person and is not paid yet/
			);
		}).pipe(Effect.provide(workspace({ seed: from, now: NOW })));
	});

	// a run cannot be made over a request it would pay, so no decision ever comes under an unpaid run that waits for it
	it.live(
		'a request dated in a paid period stops the next run until it is decided, then is carried',
		() => {
			const from = seed();
			return Effect.gen(function* () {
				const t = yield* TestWorkspace;
				const lead = yield* t.as(yield* t.sign_in('lead@example.test'));
				yield* pay(t, '2026-02');
				const request = yield* claimed(t, 50);
				assert.match(
					String(yield* Effect.flip(run(t, '2026-03'))),
					/Under approval: an entry this run would pay still waits for its decision\. Decide it, then run\./
				);
				yield* lead.approvals.decide(request, { decision: 'approve' });
				yield* t.run_due();
				yield* run(t, '2026-03');
				assert.deepEqual(yield* carriedFor(t, '2026-03', '2026-02'), {
					'MEDICAL_CLAIM/EMPLOYEE': 50
				});
			}).pipe(Effect.provide(workspace({ seed: from, now: NOW })));
		}
	);

	it.live(
		'a period worked out again that holds a record still under approval stops the run',
		() => {
			const from = seed();
			return Effect.gen(function* () {
				const t = yield* TestWorkspace;
				const lead = yield* t.as(yield* t.sign_in('lead@example.test'));
				yield* pay(t, '2026-02');
				// February is amended by HR's own correction, and an employee's claim in it still waits
				yield* overtimeKeyed(t, DAY);
				const request = yield* claimed(t, 50);
				assert.match(
					String(yield* Effect.flip(run(t, '2026-03'))),
					/Under approval: an entry this run would pay still waits for its decision\. Decide it, then run\./
				);
				yield* lead.approvals.decide(request, { decision: 'reject', reason: 'No receipt' });
				yield* t.run_due();
				yield* run(t, '2026-03');
				assert.ok(((yield* carriedFor(t, '2026-03', '2026-02'))['OVERTIME/EMPLOYEE'] ?? 0) > 0);
			}).pipe(Effect.provide(workspace({ seed: from, now: NOW })));
		}
	);

	// a run holds what it priced and everything before it; a day after its window is not its business
	it.live(
		'a decision for a day after an unpaid run goes through, and one inside it never arises',
		() => {
			const from = seed();
			return Effect.gen(function* () {
				const t = yield* TestWorkspace;
				const lead = yield* t.as(yield* t.sign_in('lead@example.test'));
				yield* pay(t, '2026-02');
				// a day of no-pay leave asked for next month: March's run does not pay it, so the run can be made
				const asked = yield* t
					.as(t.member(['employee'], { id: uuid(3), teams: ['employee'] }))
					.pipe(
						Effect.andThen((caller) =>
							caller.act({
								'leave_catalog_entry.create': [
									leaveCreate({
										entity_id: ENTITY,
										employment_id: FIRST,
										catalog_code: 'NPL',
										days: wholeDays('2026-04-10')
									})
								]
							})
						)
					);
				assert.ok(asked.kind === 'pending_approval');
				yield* run(t, '2026-03');
				yield* lead.approvals.decide(asked.request_id, { decision: 'approve' });
				yield* t.run_due();
				const { leave_catalog_entry } = yield* storedQuery(t, {
					leave_catalog_entry: { limit: 10 }
				});
				assert.equal(leave_catalog_entry.rows.length, 1);
				assert.deepEqual(yield* amendments(t), [], 'April is not paid: nothing to amend');
				// a request dated inside the unpaid run is refused when it is made, so no decision for it can come
				assert.match(
					String(yield* Effect.flip(claimed(t, 50))),
					/holds this person and is not paid yet/
				);
			}).pipe(Effect.provide(workspace({ seed: from, now: NOW })));
		}
	);

	// a leave day is read by the run of its own window only: a request dated in a paid month does not stop the next run,
	// so its last decision can come while that run is unpaid and holds the person
	for (const way of ['paid', 'deleted'] as const)
		it.live(
			`a decision that reaches a paid period is refused under an unpaid run; the run ${way}, it passes and leaves its row`,
			() => {
				const from = seed();
				return Effect.gen(function* () {
					const t = yield* TestWorkspace;
					const lead = yield* t.as(yield* t.sign_in('lead@example.test'));
					yield* pay(t, '2026-02');
					const asked = yield* t
						.as(t.member(['employee'], { id: uuid(3), teams: ['employee'] }))
						.pipe(
							Effect.andThen((caller) =>
								caller.act({
									'leave_catalog_entry.create': [
										leaveCreate({
											entity_id: ENTITY,
											employment_id: FIRST,
											catalog_code: 'NPL',
											days: wholeDays(DAY)
										})
									]
								})
							)
						);
					assert.ok(asked.kind === 'pending_approval');
					const march = yield* run(t, '2026-03');
					const decision = lead.approvals.decide(asked.request_id, { decision: 'approve' });
					assert.match(
						String(yield* Effect.flip(decision)),
						/holds this person and is not paid yet/
					);
					assert.deepEqual(yield* amendments(t), [], 'a refused decision leaves no row');
					if (way === 'deleted') yield* dropped(t, march);
					else {
						yield* (yield* t.as(t.admin)).act({
							'payroll_run.update': [{ target: march, set: { state: 'PAID' } }]
						});
						yield* t.run_due();
					}
					// the request still waits: the same decision now passes, and writes the row beside its posting
					yield* decision;
					yield* t.run_due();
					assert.deepEqual(
						(yield* amendments(t)).map((row) => [row.period, row.payroll_run_id]),
						[['2026-02', null]]
					);
				}).pipe(Effect.provide(workspace({ seed: from, now: NOW })));
			}
		);
});
