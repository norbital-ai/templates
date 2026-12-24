// An exit is a stint HR ended by terminating it: the stint records how it ended, an exit or a transfer to the stint that
// continues it, and nothing reads dates or other stints to decide it. The stint's write raises `exit` when a save makes
// one, moves its date or cancels it, and refuses a last day with no ending. Synthetic: whatever exit duties the fixture's
// law pack holds and its encashable annual-leave row prove the mechanism, not the fixture law.
import assert from 'node:assert/strict';
import { describe, it } from '@effect/vitest';
import { PlainDate } from '@norbital-ai/fuselage';
import { TestWorkspace, type Kit } from '@norbital-ai/fuselage-cli/test';
import { Effect, Schema } from 'effect';
import { verify } from '../integrity_oracle.ts';
import { isExit } from '../../src/data/model/employee_profile/service/person.ts';
import { evaluate } from '../../src/data/model/jurisdiction/service/expressions.ts';
import { idOf } from '../../src/lib/reads.ts';
import {
	EMPLOYMENT,
	ENTITY,
	PAY_GROUP,
	RESIGNED,
	current,
	keyOf,
	lawAt,
	lawWith,
	pack,
	storedQuery,
	storedReader,
	syncAll,
	uuid,
	workspace,
	packTerms,
	agreedTerms,
	refusal,
	stintOf,
	endStint
} from '../kit.ts';

const NOW = '2026-11-20T02:00:00.000Z';
const STINT = idOf('employment', EMPLOYMENT);
const PROFILE = idOf('employee_profile', uuid(4));
const agreed = agreedTerms(3000);
const terms = packTerms(3000);
const seed = lawWith(pack('ZZ', 'Asia/Kuala_Lumpur', terms, {}, [], []), {
	registered_effect: {
		PERSONAL_DATA_DISPOSAL: {
			effects: `const r = ctx.entry;
				const key = 'ZZ:PERSONAL_DATA_DISPOSAL:' + r.id + ':exit:' + r.effective_range.to;
				if (ctx.reads.obligation.some(row => row.occurrence_key === key)) return [];
				return [{ entity_id: r.entity_id, employee_id: r.employee_id, employment_id: r.id,
					title: 'Review retention', due_on: add_days(r.effective_range.to, 14), occurrence_key: key }];`
		}
	}
});

const NEXT = idOf('employment', uuid(77));
/** A write to the first stint as it stands: these fields of it. */
const writing = <const S extends object>(t: Kit, set: S) =>
	stintOf(t).pipe(Effect.map((target) => ({ target, set })));
const until = (to: string | null) => ({
	effective_range: {
		from: PlainDate.make('2025-01-01'),
		to: to === null ? null : PlainDate.unsafe(to)
	}
});
/** End the first stint on `to`, with a reason. */
const end = (t: Kit, to: string) => endStint(t, to, 'Resignation');
/** A new stint of the same person with the same company from `from`: its first terms and parameters on its first day. */
const next = (from: string) => ({
	id: NEXT,
	employee_id: PROFILE,
	entity_id: ENTITY,
	employee_number: 'W1',
	effective_range: { from: PlainDate.unsafe(from), to: null },
	terms: [
		{
			effective_from: PlainDate.unsafe(from),
			engagement: 'EMPLOYEE' as const,
			pay_group_id: idOf('pay_group', PAY_GROUP),
			...agreed
		}
	],
	parameters: [
		{
			effective_from: PlainDate.unsafe(from),
			parameters: { residency_status: 'CITIZEN', marital_status: 'SINGLE' }
		}
	]
});
/** The tasks the first stint's exit raised (`…:<stint>:exit:<last day>`), and any cash-out entry keyed for it. */
const held = (t: Kit) =>
	Effect.gen(function* () {
		const { obligation } = yield* storedQuery(t, { obligation: { limit: 200 } });
		const { leave_catalog_entry } = yield* storedQuery(t, {
			leave_catalog_entry: { where: { encashment: { eq: true } }, limit: 10 }
		});
		return {
			duties: obligation.rows.filter((row) => row.occurrence_key.includes(`:${STINT}:exit:`)),
			encashments: leave_catalog_entry.rows.length
		};
	});

describe('an exit', () => {
	it('is what the stint records: a transfer is none, and nothing after it is read', () => {
		const one = (ending: object | null, to: string | null = '2026-10-31') => ({
			id: 'a',
			employee_id: 'p',
			entity_id: 'a-1',
			effective_range: { from: '2025-01-01', to },
			ending
		});
		assert.equal(isExit(one(RESIGNED)), true);
		assert.equal(isExit(one({ kind: 'transfer', to: 'b' })), false);
		assert.equal(isExit(one(null, null)), false);
	});

	it.live(
		'raises once: duties appear once, no cash-out is keyed, and saving again adds nothing',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				yield* syncAll(t);
				yield* end(t, '2026-10-31');
				yield* t.run_due();
				const first = yield* held(t);
				const keys = first.duties.map((row) => row.occurrence_key);
				assert.ok(keys.length > 0);
				assert.equal(new Set(keys).size, keys.length);
				for (const key of keys) assert.ok(key.endsWith(`:${STINT}:exit:2026-10-31`), key);
				// the last payslip settles the leave itself
				assert.equal(first.encashments, 0);
				yield* end(t, '2026-10-31');
				yield* (yield* t.as(t.admin)).act({
					'employment.update': [
						yield* writing(t, { ending: { ...RESIGNED, reason: 'Resignation confirmed' } })
					]
				});
				yield* t.run_due();
				const second = yield* held(t);
				assert.deepEqual(second.duties.map((row) => row.occurrence_key).sort(), keys.toSorted());
				assert.equal(second.encashments, 0);
				yield* t.run_due();
				assert.deepEqual(
					(yield* verify(storedReader(t), NOW.slice(0, 10)))
						.filter((finding) => finding.invariant !== 'W1')
						.map((finding) => `${finding.invariant} ${finding.message}`),
					[]
				);
			}).pipe(Effect.provide(workspace({ seed, now: NOW })))
	);

	it.live('is not raised by a transfer: the stint it names continues it from the day after', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			yield* syncAll(t);
			yield* (yield* t.as(t.admin)).act({
				'employment.create': [next('2026-11-02')],
				'employment.update': [
					yield* writing(t, { ...until('2026-11-01'), ending: { kind: 'transfer', to: NEXT } })
				]
			});
			yield* t.run_due();
			const { duties, encashments } = yield* held(t);
			assert.deepEqual(duties, []);
			assert.equal(encashments, 0);
		}).pipe(Effect.provide(workspace({ seed, now: NOW })))
	);

	for (const [again, when] of [
		['2026-11-01', 'the next day'],
		['2029-03-01', 'years later']
	] as const)
		it.live(`stands when the person is hired again ${when}: its duties stay as they were`, () =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				yield* end(t, '2026-10-31');
				yield* t.run_due();
				const first = (yield* held(t)).duties;
				assert.ok(first.length > 0);
				yield* (yield* t.as(t.admin)).act({ 'employment.create': [next(again)] });
				yield* t.run_due();
				assert.deepEqual((yield* held(t)).duties, first);
				assert.deepEqual((yield* stintOf(t)).ending, { ...RESIGNED, reason: 'Resignation' });
			}).pipe(Effect.provide(workspace({ seed, now: NOW })))
		);

	it.live('moved, its duties follow the new date; cancelled, its open duties close', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			yield* end(t, '2026-10-31');
			yield* t.run_due();
			const first = (yield* held(t)).duties;
			assert.ok(first.length > 0);
			yield* end(t, '2026-09-30');
			yield* t.run_due();
			const moved = (yield* held(t)).duties;
			const open = moved.filter((row) => row.state === 'OPEN');
			assert.deepEqual(
				open.map((row) => row.occurrence_key).sort(),
				first.map((row) => row.occurrence_key.replace('2026-10-31', '2026-09-30')).sort()
			);
			// a duty counted from the last day is due on a new day
			const due = (rows: typeof first) => rows.map((row) => String(row.due_on)).sort();
			assert.notDeepEqual(due(open), due(first));
			assert.deepEqual(
				moved
					.filter((row) => row.state === 'SUPERSEDED')
					.map((row) => row.id)
					.sort(),
				first.map((row) => row.id).sort()
			);
			// clearing the last day cancels the exit, and takes how the stint ended with it
			yield* endStint(t, null);
			yield* t.run_due();
			assert.equal((yield* stintOf(t)).ending ?? null, null);
			const cancelled = (yield* held(t)).duties;
			assert.equal(cancelled.length, 2 * first.length);
			assert.deepEqual(
				cancelled.filter((row) => row.state === 'OPEN'),
				[]
			);
		}).pipe(Effect.provide(workspace({ seed, now: NOW })))
	);

	it.live(
		'recorded again, the duties it superseded open, whatever HR wrote on them; one HR waived stays waived',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				const admin = yield* t.as(t.admin);
				const recorded = end(t, '2026-10-31').pipe(Effect.andThen(t.run_due()));
				const cancelled = endStint(t, null).pipe(Effect.andThen(t.run_due()));
				yield* recorded;
				const [first] = (yield* held(t)).duties;
				assert.ok(first !== undefined);
				const duty = held(t).pipe(
					Effect.map(({ duties }) => {
						const row = duties.find(({ id }) => id === first.id);
						return [row?.kind, row?.state, row?.waiver_reason ?? null];
					})
				);
				const written = (set: { readonly waiver_reason: string; readonly state?: 'WAIVED' }) =>
					Effect.gen(function* () {
						const target = yield* current(t, 'obligation', first.id);
						yield* admin.act({ 'obligation.update': [{ target, set }] });
					});
				assert.deepEqual(yield* duty, ['EXIT_DUTY', 'OPEN', null]);

				yield* cancelled;
				assert.deepEqual(yield* duty, ['EXIT_DUTY', 'SUPERSEDED', 'The exit was cancelled.']);
				yield* written({ waiver_reason: 'They stay after all' });
				assert.deepEqual(yield* duty, ['EXIT_DUTY', 'SUPERSEDED', 'They stay after all']);
				yield* recorded;
				assert.deepEqual(yield* duty, ['EXIT_DUTY', 'OPEN', null]);

				// a waiver of HR's own is theirs, even in the words the server uses
				yield* written({ state: 'WAIVED', waiver_reason: 'The exit was cancelled.' });
				yield* cancelled;
				yield* recorded;
				assert.deepEqual(yield* duty, ['EXIT_DUTY', 'WAIVED', 'The exit was cancelled.']);
			}).pipe(Effect.provide(workspace({ seed, now: NOW })))
	);
});

// Whoever writes a stint's last day says how it ended, in the same write: a sheet, an import or the assistant.
describe('a last day written with no ending, or an ending with no last day', () => {
	/** The key a write to the first stint is refused with, the stint left as it stood. */
	const refused = <A, E>(t: Kit, write: Effect.Effect<A, E>) =>
		Effect.gen(function* () {
			const before = yield* stintOf(t);
			const key = keyOf(yield* refusal(write));
			assert.deepEqual(yield* stintOf(t), before);
			return key;
		});

	it.live('is refused, and so is a transfer that names no stint that continues it', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			const admin = yield* t.as(t.admin);
			assert.equal(
				yield* refused(
					t,
					admin.act({ 'employment.update': [yield* writing(t, until('2026-10-31'))] })
				),
				'errors.employment_last_day_needs_ending'
			);
			assert.equal(
				yield* refused(
					t,
					admin.act({ 'employment.update': [yield* writing(t, { ending: RESIGNED })] })
				),
				'errors.employment_ending_needs_last_day'
			);
			// an exit recorded now names its ground
			assert.equal(
				yield* refused(
					t,
					admin.act({
						'employment.update': [
							yield* writing(t, {
								...until('2026-10-31'),
								ending: { kind: 'exit', encash_leave: true }
							})
						]
					})
				),
				'errors.employment_exit_needs_ground'
			);
			const transferred = yield* writing(t, {
				...until('2026-10-31'),
				ending: { kind: 'transfer', to: NEXT }
			});
			// no such stint: the platform refuses a link to nothing
			assert.equal(
				(yield* refusal(admin.act({ 'employment.update': [transferred] }))).field,
				'ending.to'
			);
			// one that is no later stint of the person: itself
			assert.equal(
				yield* refused(
					t,
					admin.act({
						'employment.update': [
							yield* writing(t, {
								...until('2026-10-31'),
								ending: { kind: 'transfer', to: STINT }
							})
						]
					})
				),
				'errors.employment_ending_names_next'
			);
		}).pipe(Effect.provide(workspace({ seed, now: NOW })))
	);

	it.live(
		'a stint a transfer named is not deleted from under it: the transfer is undone in the same write',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				const admin = yield* t.as(t.admin);
				yield* admin.act({
					'employment.create': [next('2026-11-01')],
					'employment.update': [
						yield* writing(t, { ...until('2026-10-31'), ending: { kind: 'transfer', to: NEXT } })
					]
				});
				// its first day moves as any stint's does: the transfer is what the first stint records, not the dates
				yield* admin.act({
					'employment.update': [
						{
							target: yield* stintOf(t, NEXT),
							set: { effective_range: { from: PlainDate.make('2026-11-05'), to: null } }
						}
					]
				});
				assert.deepEqual((yield* stintOf(t)).ending, { kind: 'transfer', to: NEXT });
				assert.equal(
					keyOf(
						yield* refusal(
							admin.act({ 'employment.delete': [{ target: yield* stintOf(t, NEXT) }] })
						)
					),
					'errors.employment_ending_names_next'
				);
				yield* admin.act({
					'employment.delete': [{ target: yield* stintOf(t, NEXT) }],
					'employment.update': [yield* writing(t, { ...until(null), ending: null })]
				});
				const { employment } = yield* storedQuery(t, { employment: { limit: 10 } });
				assert.deepEqual(
					employment.rows.map((row) => [row.id, row.effective_range.to, row.ending ?? null]),
					[[STINT, null, null]]
				);
			}).pipe(Effect.provide(workspace({ seed, now: NOW })))
	);
});

// An exit from before the ground was asked holds none. It stands, and only a write that records how it ended again is
// asked for the ground.
describe('an exit that holds no ground', () => {
	const UNNAMED = { kind: 'exit', encash_leave: true } as const;
	const old = {
		...seed,
		employment: (seed.employment ?? []).map((row) => ({
			...row,
			effective_range: { from: '2025-01-01', to: '2026-10-31' },
			ending: UNNAMED
		}))
	};

	it.live(
		'keeps it through a write that leaves how it ended alone, and is asked for one by a write that does not',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				const admin = yield* t.as(t.admin);
				yield* admin.act({ 'employment.update': [yield* writing(t, until('2026-11-15'))] });
				const moved = yield* stintOf(t);
				assert.deepEqual([moved.effective_range.to, moved.ending], ['2026-11-15', UNNAMED]);
				assert.equal(
					keyOf(
						yield* refusal(
							admin.act({
								'employment.update': [
									yield* writing(t, { ending: { kind: 'exit', encash_leave: false } })
								]
							})
						)
					),
					'errors.employment_exit_needs_ground'
				);
				yield* admin.act({
					'employment.update': [yield* writing(t, { ending: { ...RESIGNED, encash_leave: false } })]
				});
				assert.deepEqual((yield* stintOf(t)).ending, { ...RESIGNED, encash_leave: false });
			}).pipe(Effect.provide(workspace({ seed: old, now: NOW })))
	);
});

// A law's exit duties read what the law was told of the person on the last day: a statutory parameter in force then.
// Here, a fact the fixture's law declares and the one exit duty whose condition reads it.
const ANSWER = { review_exit: true };
const DUTY = 'PERSONAL_DATA_DISPOSAL';
/** The exit duties whose condition reads the answer. */
const reports = (t: Kit) =>
	storedQuery(t, { obligation: { limit: 100 } }).pipe(
		Effect.map(({ obligation }) =>
			obligation.rows.filter((row) => String(row.occurrence_key).startsWith(`ZZ:${DUTY}:`))
		)
	);
const answering = () =>
	workspace({
		seed: lawWith(seed, {
			employee_statutory_parameters: { properties: { review_exit: { type: 'boolean' } } },
			registered_effect: {
				[DUTY]: {
					condition: "return get(ctx.entry, 'statutory_parameters.review_exit', false) === true;"
				}
			}
		}),
		now: '2026-07-01T02:00:00.000Z'
	});

describe('what an exit duty reads of the person', () => {
	it.live('a parameter in force on the last day: the exit duty that reads it follows', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			yield* (yield* t.as(t.admin)).act({
				'statutory_parameters.create': [
					{ employment_id: STINT, effective_from: PlainDate.make('2026-06-01'), parameters: ANSWER }
				]
			});
			// two saves, each with its own effects: both raise the hire duties, so they run one after the other
			yield* t.run_due();
			yield* end(t, '2026-06-30');
			yield* t.run_due();
			assert.equal((yield* reports(t)).length, 1);
		}).pipe(Effect.provide(answering()))
	);

	it.live('without it the duty is not raised', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			yield* end(t, '2026-06-30');
			yield* t.run_due();
			assert.deepEqual(yield* reports(t), []);
		}).pipe(Effect.provide(answering()))
	);

	// someone engaged as a payee leaves the same way: the duty names the employment and the last day
	it('an exit duty is keyed by its employment and last day, whatever the engagement', () => {
		const row = lawAt('ZZ', NOW.slice(0, 10)).rows.registered_effect.find(
			(effect) => effect.code === 'PERSONAL_DATA_DISPOSAL'
		);
		const payee = {
			id: 'stint-1',
			entity_id: 'entity-1',
			employee_id: 'employee-1',
			engagement: 'PAYEE',
			effective_range: { from: '2026-01-01', to: '2026-06-30' },
			terms,
			statutory_parameters: {}
		};
		const raised = Schema.decodeUnknownSync(
			Schema.Array(Schema.Struct({ occurrence_key: Schema.String }))
		)(
			evaluate(
				String(row?.effects),
				{ lookup: row?.lookup ?? {}, entry: payee, after: payee, reads: { obligation: [] } },
				'PERSONAL_DATA_DISPOSAL'
			)
		);
		assert.deepEqual(
			raised.map((task) => task.occurrence_key),
			['ZZ:PERSONAL_DATA_DISPOSAL:stint-1:exit:2026-06-30']
		);
	});
});
