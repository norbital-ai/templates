// What reaches a closed month besides a person's own entries: a holiday or a shift the company corrects, and a change
// that waits for approval. Each goes through the models' own acts.
import assert from 'node:assert/strict';
import { describe, it } from '@effect/vitest';
import { Instant, PlainDate, type PlainTime } from '@norbital-ai/fuselage';
import { TestWorkspace, type Kit } from '@norbital-ai/fuselage-cli/test';
import { Effect, Schema } from 'effect';
import { idOf } from '../../src/lib/reads.ts';
import {
	carriedFor,
	closed,
	overtimeKeyed,
	ownLines,
	pay,
	rostered,
	run,
	settled
} from '../pay_kit.ts';
import {
	ENTITY,
	REST,
	WORK,
	current,
	lawWith,
	leaveCreate,
	uuid,
	wholeDays,
	workspace,
	storedQuery,
	withSecond,
	withLead
} from '../kit.ts';

const NOW = '2026-03-20T02:00:00.000Z';
const MONTHS = ['2026-02', '2026-03'];
const base = () => rostered(MONTHS);
type Seed = ReturnType<typeof base>;
const FIRST = idOf('employment', uuid(6));
const SECOND = uuid(906);
/** The two people. */
const WORKER = uuid(4);
const COLLEAGUE = uuid(904);
const DAY = '2026-02-10';

/** A second person in the same company, on the same roster. */
const twoPeople = (): Seed => withSecond(base(), true);
const OTHER = uuid(950);
const OTHER_GROUP = uuid(951);
const OTHER_SHIFT = uuid(953);
/** The second person works for a sister company with its own payroll and shift. */
const twoCompanies = (months: readonly string[]): Seed => {
	const from = withSecond(rostered(months), true);
	const [company] = from.entity ?? [];
	const [change] = from.entity_change ?? [];
	const [group] = from.pay_group ?? [];
	const shift = from.shift_definition?.find((row) => row.id === WORK);
	assert.ok(company !== undefined && change !== undefined);
	assert.ok(group !== undefined && shift !== undefined);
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
		),
		shift_definition: [
			...(from.shift_definition ?? []),
			{ ...shift, id: OTHER_SHIFT, entity_id: OTHER }
		],
		roster_entry: (from.roster_entry ?? []).map((row) =>
			row.employment_id === SECOND ? { ...row, shift_definition_id: OTHER_SHIFT } : row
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
/** What March's draft carries for an earlier month on one of a person's lines. */
const carried = (t: Kit, employee: string, period: string, code: string) =>
	carriedFor(t, '2026-03', period, employee).pipe(
		Effect.map((lines) => lines[`${code}/EMPLOYEE`] ?? 0)
	);

const clock = Schema.decodeUnknownSync(
	Schema.declare<PlainTime>((time): time is PlainTime => typeof time === 'string')
);
describe('what the company corrects', () => {
	it.live('a holiday published in a closed month is paid to everyone who worked it', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			yield* pay(t, '2026-02');
			const admin = yield* t.as(t.admin);
			yield* admin.act({ 'holiday.create': [holiday(ENTITY, DAY)] });
			const march = yield* run(t, '2026-03');
			for (const employee of [WORKER, COLLEAGUE])
				assert.equal(yield* carried(t, employee, '2026-02', 'HOLIDAY_WORK'), 29);
			// renaming it moves nobody's pay: with March closed, April carries nothing
			yield* closed(t, march);
			const { holiday: declared } = yield* storedQuery(t, { holiday: { limit: 1 } });
			const [target] = declared.rows;
			assert.ok(target !== undefined);
			yield* admin.act({ 'holiday.update': [{ target, set: { name: 'Renamed' } }] });
			yield* run(t, '2026-04');
			for (const employee of [WORKER, COLLEAGUE])
				for (const period of MONTHS)
					assert.deepEqual(yield* carriedFor(t, '2026-04', period, employee), {});
		}).pipe(Effect.provide(workspace({ seed: twoPeople(), now: NOW })))
	);

	it.live('a draft holiday in a closed month pays nobody until it is published', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			yield* pay(t, '2026-02');
			const admin = yield* t.as(t.admin);
			const { published_at, ...drafted } = holiday(ENTITY, DAY);
			yield* admin.act({ 'holiday.create': [drafted] });
			yield* run(t, '2026-03');
			for (const employee of [WORKER, COLLEAGUE])
				assert.deepEqual(yield* carriedFor(t, '2026-03', '2026-02', employee), {});
			const { holiday: stored } = yield* storedQuery(t, { holiday: { limit: 1 } });
			const [target] = stored.rows;
			assert.ok(target !== undefined);
			yield* admin.act({ 'holiday.update': [{ target, set: { published_at } }] });
			// the open draft follows
			yield* settled(t);
			for (const employee of [WORKER, COLLEAGUE])
				assert.equal(yield* carried(t, employee, '2026-02', 'HOLIDAY_WORK'), 29);
		}).pipe(Effect.provide(workspace({ seed: twoPeople(), now: NOW })))
	);

	it.live('holidays of two companies saved together reach each company for its own day', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			for (const period of ['2026-01', '2026-02']) {
				yield* pay(t, period);
				yield* pay(t, period, OTHER_GROUP, OTHER);
			}
			yield* (yield* t.as(t.admin)).act({
				'holiday.create': [holiday(ENTITY, '2026-01-13'), holiday(OTHER, DAY)]
			});
			yield* run(t, '2026-03');
			yield* run(t, '2026-03', OTHER_GROUP, OTHER);
			assert.equal(yield* carried(t, WORKER, '2026-01', 'HOLIDAY_WORK'), 29);
			assert.deepEqual(yield* carriedFor(t, '2026-03', '2026-02', WORKER), {});
			assert.deepEqual(yield* carriedFor(t, '2026-03', '2026-01', COLLEAGUE), {});
			assert.equal(yield* carried(t, COLLEAGUE, '2026-02', 'HOLIDAY_WORK'), 29);
		}).pipe(
			Effect.provide(workspace({ seed: twoCompanies(['2026-01', '2026-02', '2026-03']), now: NOW }))
		)
	);

	it.live('a holiday moved to another company is taken back in one and paid in the other', () =>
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
			yield* run(t, '2026-03');
			yield* run(t, '2026-03', OTHER_GROUP, OTHER);
			assert.equal(yield* carried(t, WORKER, '2026-02', 'HOLIDAY_WORK'), -29);
			assert.equal(yield* carried(t, COLLEAGUE, '2026-02', 'HOLIDAY_WORK'), 29);
		}).pipe(Effect.provide(workspace({ seed: twoCompanies(MONTHS), now: NOW })))
	);

	it.live('work events for the company and for one person, saved together, reach both', () =>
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
			yield* run(t, '2026-03');
			assert.equal(yield* carried(t, WORKER, '2026-01', 'SHUTDOWN_PAY'), 300);
			assert.equal(yield* carried(t, WORKER, '2026-02', 'SHUTDOWN_PAY'), 300);
			assert.deepEqual(yield* carriedFor(t, '2026-03', '2026-01', COLLEAGUE), {});
			assert.equal(yield* carried(t, COLLEAGUE, '2026-02', 'SHUTDOWN_PAY'), 300);
		}).pipe(
			Effect.provide(
				workspace({
					// an allowance of 300 in a month a shutdown fell in
					seed: lawWith(withSecond(rostered(['2026-01', '2026-02', '2026-03']), true), {
						allowance_catalog: {
							SHUTDOWN_PAY: {
								description: 'An allowance for a month with a shutdown.',
								lookup: {},
								subtotal: 'REGULAR_PAY',
								direction: 'ADD',
								eligibility: `const { from, to } = ctx.run.salary_coverage;
return ctx.work_events.some((event) =>
	event.code === 'EMPLOYER_SHUTDOWN' && event.from <= to && event.to >= from
);`,
								conversion: 'return 300;'
							}
						}
					}),
					now: NOW
				})
			)
		)
	);

	it.live('a shift closed days used is edited, and the closed month is worked out again', () => {
		const seed = base();
		const docked = {
			...seed,
			contract_terms: (seed.contract_terms ?? []).map((row) => ({
				...row,
				dock_undertime: true
			}))
		};
		return Effect.gen(function* () {
			const t = yield* TestWorkspace;
			yield* pay(t, '2026-02');
			// an hour longer than the eight clocked
			yield* (yield* t.as(t.admin)).act({
				'shift_definition.update': [
					{
						target: yield* current(t, 'shift_definition', idOf('shift_definition', WORK)),
						set: {
							variant: {
								day_type: 'WORK',
								start_time: clock('08:00'),
								end_time: clock('17:00'),
								ends_next_day: false,
								breaks: []
							}
						}
					}
				]
			});
			yield* run(t, '2026-03');
			// a ninth of a day's 100 on each of February's 24 days
			assert.equal(yield* carried(t, WORKER, '2026-02', 'UNDERTIME'), -266.66);
		}).pipe(Effect.provide(workspace({ seed: docked, now: NOW })));
	});

	it.live(
		'a shift pattern someone follows is edited after pay, and their closed month is worked out again',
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
						effective_range: { from: '2025-01-01', to: null },
						pattern: days(rest)
					}
				],
				contract_terms: (seed.contract_terms ?? []).map((row) => ({
					...row,
					shift_pattern_id: PATTERN
				})),
				// the roster holds no Saturday
				roster_entry: (seed.roster_entry ?? []).filter(
					(row) => new Date(`${String(row.work_date)}T00:00:00Z`).getUTCDay() !== 6
				)
			};
			return Effect.gen(function* () {
				const t = yield* TestWorkspace;
				yield* pay(t, '2026-02');
				yield* run(t, '2026-03');
				assert.deepEqual(yield* carriedFor(t, '2026-03', '2026-02'), {});
				yield* (yield* t.as(t.admin)).act({
					'shift_pattern.update': [
						{ target: yield* current(t, 'shift_pattern', PATTERN), set: { pattern: days(work) } }
					]
				});
				yield* settled(t);
				// February's four Saturdays are now days missed, at 2,800 over 28 days
				assert.equal(yield* carried(t, WORKER, '2026-02', 'PRORATED'), -400);
			}).pipe(Effect.provide(workspace({ seed: followed, now: NOW })));
		}
	);
});

describe('a change that waits for approval', () => {
	// the employee team's manager
	const seed = (): Seed => withLead(base());
	const worker = (t: Kit) =>
		t.as(t.member(['employee', 'requester'], { id: uuid(3), teams: ['employee'] }));
	const claimed = (t: Kit, quantity: number) =>
		worker(t).pipe(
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
			),
			Effect.map((asked) => {
				assert.ok(asked.kind === 'pending_approval');
				return asked.request_id;
			})
		);
	const unpaidLeave = (t: Kit, date: string) =>
		worker(t).pipe(
			Effect.andThen((caller) =>
				caller.act({
					'leave_catalog_entry.create': [
						leaveCreate({
							entity_id: ENTITY,
							employment_id: FIRST,
							catalog_code: 'NPL',
							days: wholeDays(date)
						})
					]
				})
			),
			Effect.map((asked) => {
				assert.ok(asked.kind === 'pending_approval');
				return asked.request_id;
			})
		);

	it.live('a rejected request is carried by no run', () => {
		const from = seed();
		return Effect.gen(function* () {
			const t = yield* TestWorkspace;
			const lead = yield* t.as(yield* t.sign_in('lead@example.test'));
			yield* pay(t, '2026-02');
			const request = yield* claimed(t, 50);
			yield* lead.approvals.decide(request, { decision: 'reject', reason: 'No receipt' });
			yield* run(t, '2026-03');
			assert.deepEqual(yield* carriedFor(t, '2026-03', '2026-02'), {});
		}).pipe(Effect.provide(workspace({ seed: from, now: NOW })));
	});

	it.live(
		'a request dated in a closed month is in no run until it is approved, then the draft carries it',
		() => {
			const from = seed();
			return Effect.gen(function* () {
				const t = yield* TestWorkspace;
				const lead = yield* t.as(yield* t.sign_in('lead@example.test'));
				yield* pay(t, '2026-02');
				const request = yield* claimed(t, 50);
				yield* run(t, '2026-03');
				assert.deepEqual(yield* carriedFor(t, '2026-03', '2026-02'), {});
				yield* lead.approvals.decide(request, { decision: 'approve' });
				yield* settled(t);
				assert.deepEqual(yield* carriedFor(t, '2026-03', '2026-02'), {
					'MEDICAL_CLAIM/EMPLOYEE': 50
				});
			}).pipe(Effect.provide(workspace({ seed: from, now: NOW })));
		}
	);

	it.live(
		'a month worked out again pays what is approved: a record still under approval is not in it',
		() => {
			const from = seed();
			return Effect.gen(function* () {
				const t = yield* TestWorkspace;
				const lead = yield* t.as(yield* t.sign_in('lead@example.test'));
				yield* pay(t, '2026-02');
				// HR corrects February itself, and an employee's claim in it still waits
				yield* overtimeKeyed(t, DAY);
				const request = yield* claimed(t, 50);
				yield* run(t, '2026-03');
				const before = yield* carriedFor(t, '2026-03', '2026-02');
				assert.ok((before['OVERTIME/EMPLOYEE'] ?? 0) > 0);
				assert.equal(before['MEDICAL_CLAIM/EMPLOYEE'], undefined);
				yield* lead.approvals.decide(request, { decision: 'reject', reason: 'No receipt' });
				yield* settled(t);
				assert.deepEqual(yield* carriedFor(t, '2026-03', '2026-02'), before);
			}).pipe(Effect.provide(workspace({ seed: from, now: NOW })));
		}
	);

	it.live('a decision for a day after the month of a draft leaves the draft as it was', () => {
		const from = seed();
		return Effect.gen(function* () {
			const t = yield* TestWorkspace;
			const lead = yield* t.as(yield* t.sign_in('lead@example.test'));
			yield* pay(t, '2026-02');
			const request = yield* unpaidLeave(t, '2026-04-10');
			yield* run(t, '2026-03');
			const before = yield* ownLines(t, '2026-03');
			yield* lead.approvals.decide(request, { decision: 'approve' });
			yield* settled(t);
			assert.deepEqual(yield* ownLines(t, '2026-03'), before);
			assert.deepEqual(yield* carriedFor(t, '2026-03', '2026-02'), {});
		}).pipe(Effect.provide(workspace({ seed: from, now: NOW })));
	});

	// the last decision on a day of a closed month can come at any time: the run open then, or the next one, carries it
	for (const way of ['while March is a draft', 'once March is closed'] as const)
		it.live(`a decision that reaches a closed month is carried: made ${way}`, () => {
			const from = seed();
			return Effect.gen(function* () {
				const t = yield* TestWorkspace;
				const lead = yield* t.as(yield* t.sign_in('lead@example.test'));
				yield* pay(t, '2026-02');
				const request = yield* unpaidLeave(t, DAY);
				const march = yield* run(t, '2026-03');
				assert.deepEqual(yield* carriedFor(t, '2026-03', '2026-02'), {});
				if (way === 'once March is closed') yield* closed(t, march);
				yield* lead.approvals.decide(request, { decision: 'approve' });
				yield* settled(t);
				const on = way === 'once March is closed' ? '2026-04' : '2026-03';
				if (on === '2026-04') yield* run(t, on);
				// a day of February, at 2,800 over 28 days
				assert.equal((yield* carriedFor(t, on, '2026-02'))['NPL/EMPLOYEE'], -100);
			}).pipe(Effect.provide(workspace({ seed: from, now: NOW })));
		});
});
