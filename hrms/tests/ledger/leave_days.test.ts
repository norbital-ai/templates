// Leave falls on days the person works. One check answers for the form and the server: the roster's day, else the
// pattern's or the ordinary week's, exactly as a run plans it, and the holidays that are theirs. The form asks the
// server (`leave_days`), which judges with the write's own checks on the write's own reads.
import assert from 'node:assert/strict';
import { describe, it } from '@effect/vitest';
import { PlainDate, type Id } from '@norbital-ai/fuselage';
import { TestWorkspace, type Caller, type Kit } from '@norbital-ai/fuselage-cli/test';
import { DateTime, Effect, Schema } from 'effect';
import { periodOn } from '../../src/data/model/employee_profile/employee_balance/service/core.ts';
import { lawsOf } from '../../src/data/model/jurisdiction/service/law.ts';
import {
	leaveOffDay,
	type LeaveDays
} from '../../src/data/model/roster_entry/service/attendance.ts';
import type { JsonObject } from '../../src/lib/foundation.ts';
import { idOf, objectValue } from '../../src/lib/reads.ts';
import { pay } from '../pay_kit.ts';
import {
	EMPLOYMENT,
	ENTITY,
	accountsIn,
	keyOf,
	lawWith,
	leaveCreate,
	measureOf,
	pack,
	packTerms,
	refusal,
	storedQuery,
	syncAll,
	uuid,
	wholeDays,
	withLead,
	withSecond,
	workspace
} from '../kit.ts';

// 2026-07-18 is a Saturday, 2026-07-19 a Sunday, 2026-07-20 a Monday
const [SATURDAY, SUNDAY, MONDAY] = ['2026-07-18', '2026-07-19', '2026-07-20'] as const;
const days = (own: Partial<LeaveDays> & { readonly week?: number }): LeaveDays => ({
	terms: () => (own.week === undefined ? {} : { normal_days_per_week: own.week }),
	employer: () => ({ payment_schedule: { non_working_weekdays: [0, 6] } }),
	shifts: new Map(),
	patterns: new Map(),
	roster: new Map(),
	holidays: [],
	employee: 'p1',
	...own
});
const holiday = (date: string, more: Record<string, unknown> = {}) => ({
	date,
	published_at: '2026-01-01T00:00:00.000Z',
	employee_id: null,
	given_to: 'EVERYONE',
	...more
});

describe('the day leave may fall on', () => {
	it('is a day of the ordinary week, which a six-day contract widens', () => {
		assert.equal(leaveOffDay(MONDAY, days({})), undefined);
		assert.equal(leaveOffDay(SATURDAY, days({})), 'REST');
		assert.equal(leaveOffDay(SATURDAY, days({ week: 6 })), undefined);
		assert.equal(leaveOffDay(SUNDAY, days({ week: 6 })), 'REST');
	});
	it('follows the roster before the plan: a rostered Sunday is worked, a rostered-off Monday is not', () => {
		const shifts = new Map([
			['work', { variant: { day_type: 'WORK' } }],
			['off', { variant: { day_type: 'REST' } }]
		]);
		const roster = new Map([
			[SUNDAY, { shift_definition_id: 'work' }],
			[MONDAY, { shift_definition_id: 'off' }]
		]);
		assert.equal(leaveOffDay(SUNDAY, days({ shifts, roster })), undefined);
		assert.equal(leaveOffDay(MONDAY, days({ shifts, roster })), 'REST');
	});
	it('is no holiday of theirs: unpublished, another person’s, or one in lieu of a day they worked is not', () => {
		assert.equal(leaveOffDay(MONDAY, days({ holidays: [holiday(MONDAY)] })), 'HOLIDAY');
		assert.equal(
			leaveOffDay(MONDAY, days({ holidays: [holiday(MONDAY, { published_at: null })] })),
			undefined
		);
		assert.equal(
			leaveOffDay(MONDAY, days({ holidays: [holiday(MONDAY, { employee_id: 'p2' })] })),
			undefined
		);
		const inLieu = holiday(MONDAY, {
			given_to: 'ONLY_IF_OFF_ON_REPLACED_DATE',
			replaces: SATURDAY
		});
		// off on the Saturday it replaces: the Monday is theirs; a six-day week worked it, so it is not
		assert.equal(leaveOffDay(MONDAY, days({ holidays: [inLieu] })), 'HOLIDAY');
		assert.equal(leaveOffDay(MONDAY, days({ week: 6, holidays: [inLieu] })), undefined);
	});
	it('is no holiday of a person given another day for it, who keeps that day instead', () => {
		const given = (employee_id: string) =>
			days({
				holidays: [holiday(MONDAY), holiday('2026-07-21', { employee_id, replaces: MONDAY })]
			});
		assert.equal(leaveOffDay(MONDAY, given('p1')), undefined);
		assert.equal(leaveOffDay('2026-07-21', given('p1')), 'HOLIDAY');
		// someone else's day moves nothing of theirs
		assert.equal(leaveOffDay(MONDAY, given('p2')), 'HOLIDAY');
		assert.equal(leaveOffDay('2026-07-21', given('p2')), undefined);
	});
});

const NOW = '2026-08-05T02:00:00.000Z';
const HOLIDAY = '2026-07-21';
const JULY = PlainDate.unsafe('2026-07-01');
// the pack's worker and a second person, in a company with one public holiday
const seed = withSecond({
	...pack('MY', 'Asia/Kuala_Lumpur', packTerms(3120, 'MANUAL_LABOUR'), {}, [], []),
	holiday: [
		{
			id: uuid(20),
			entity_id: ENTITY,
			kind: 'PUBLIC_HOLIDAY',
			given_to: 'EVERYONE',
			published_at: '2025-12-01T00:00:00.000Z',
			date: HOLIDAY,
			name: 'Public'
		}
	]
});
/** The same people with a balance keyed by hand: a row that draws on annual leave, and one that counts hours. */
const counted = (() => {
	const row = (lookup: JsonObject) => ({
		description: 'A row of the fixture.',
		paid_share: '1',
		subtotal: 'WAGE_ARREARS',
		lookup: { window: 'SERVICE_YEAR', ...lookup }
	});
	const law = lawWith(seed, {
		leave_catalog: {
			EMERGENCY_LEAVE: row({
				unit: 'DAY',
				accounts: [{ account: 'leave', code: 'ANNUAL_LEAVE', measure: 'used' }]
			}),
			TIME_OFF: row({ unit: 'HOUR', grant_days: 0 })
		}
	});
	const period = (code: string) =>
		periodOn(
			objectValue(
				lawsOf(law)('MY', NOW.slice(0, 10))?.rows.leave_catalog.find((one) => one.code === code)
					?.lookup
			),
			{ scope: 'MY', started: '2025-01-01', events: [] },
			NOW.slice(0, 10)
		);
	return {
		...law,
		employee_balance: (seed.employee_balance ?? []).map((held) => ({
			...held,
			account: {
				leave: {
					ANNUAL_LEAVE: { [period('ANNUAL_LEAVE')]: { entitled: 5, used: 2 } },
					TIME_OFF: { [period('TIME_OFF')]: { entitled: 12 } }
				}
			}
		}))
	};
})();
const ask = (date: string) =>
	leaveCreate({
		employment_id: idOf('employment', EMPLOYMENT),
		catalog_code: 'ANNUAL_LEAVE',
		days: wholeDays(date)
	});
/** The pack's worker, who may file their own leave. */
const worker = (t: Kit) =>
	t.as(t.member(['employee', 'requester'], { id: uuid(3), teams: ['employee'] }));
/** An HR controller of the pack's company. */
const payroll = (t: Kit) =>
	t.as(t.member(['hr_controller'], { id: uuid(77), teams: ['hr_controller'] }));
const Answer = Schema.Struct({
	types: Schema.Array(
		Schema.Struct({ code: Schema.String, left: Schema.optionalKey(Schema.Number) })
	),
	month: Schema.Array(
		Schema.Struct({
			date: Schema.String,
			off: Schema.optionalKey(Schema.String),
			holiday: Schema.optionalKey(Schema.String),
			blocked: Schema.Boolean,
			taken: Schema.Array(Schema.String)
		})
	),
	takes: Schema.Number,
	before: Schema.optionalKey(Schema.Number),
	after: Schema.optionalKey(Schema.Number),
	reason: Schema.optionalKey(Schema.String)
});
/** What the form's call answers a caller who asks these half days of the worker's annual leave. */
const asked = (
	by: Caller,
	days: ReturnType<typeof wholeDays>,
	more: {
		readonly employment?: Id<'employment'>;
		readonly month?: PlainDate;
		readonly entry?: Id<'leave_catalog_entry'>;
	} = {}
) =>
	by.run(
		'leave_days',
		{
			employment: idOf('employment', EMPLOYMENT),
			code: 'ANNUAL_LEAVE',
			days: days.map(({ date, part }) => ({ date: PlainDate.unsafe(date), part })),
			...more
		},
		Answer
	);

describe('a leave entry written to the server', () => {
	it.live(
		'is refused on a rest day and on a holiday, whoever writes it, and taken on a working day',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				yield* syncAll(t);
				const admin = yield* t.as(t.admin);
				const me = yield* worker(t);
				for (const by of [admin, me]) {
					const rest = yield* refusal(by.act({ 'leave_catalog_entry.create': [ask(SATURDAY)] }));
					assert.match(String(rest.message), /2026-07-18 is a rest day/);
					const off = yield* refusal(by.act({ 'leave_catalog_entry.create': [ask(HOLIDAY)] }));
					assert.match(String(off.message), /2026-07-21 is a holiday/);
				}
				yield* admin.act({ 'leave_catalog_entry.create': [ask(MONDAY)] });
			}).pipe(Effect.provide(workspace({ seed, now: NOW })))
	);
});

describe('what the leave form asks the server before it saves', () => {
	// the form's first question, for HR's form and the person's own: a person is chosen and no leave type yet
	it.live(
		'says what leave is on offer and how the month stands before a leave type is chosen',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				yield* syncAll(t);
				for (const by of [yield* payroll(t), yield* worker(t)]) {
					const opened = yield* by.run(
						'leave_days',
						{ employment: idOf('employment', EMPLOYMENT), days: [], month: JULY },
						Answer
					);
					assert.deepEqual(
						opened.types.map(({ code, left }) => [code, left]),
						[
							['ANNUAL_LEAVE', 8],
							['MEDICAL_LEAVE', 14],
							['NPL', undefined]
						]
					);
					assert.equal(opened.month.find(({ date }) => date === SATURDAY)?.off, 'REST');
					assert.equal(opened.reason, undefined);
				}
			}).pipe(Effect.provide(workspace({ seed, now: NOW })))
	);

	it.live('a request that fits says what it takes and what is left, half a day by half', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			yield* syncAll(t);
			const hr = yield* payroll(t);
			const whole = yield* asked(hr, wholeDays(MONDAY));
			assert.deepEqual(
				[whole.takes, whole.before, whole.after, whole.reason],
				[1, 8, 7, undefined]
			);
			const half = yield* asked(hr, [{ date: MONDAY, part: 'PM' }]);
			assert.deepEqual(
				[half.takes, half.before, half.after, half.reason],
				[0.5, 8, 7.5, undefined]
			);
			// the leave on offer is the law's, with what the ledger holds of each; a row with no limit says none
			assert.deepEqual(
				whole.types.map(({ code, left }) => [code, left]),
				[
					['ANNUAL_LEAVE', 8],
					['MEDICAL_LEAVE', 14],
					['NPL', undefined]
				]
			);
			// what it said fits, saves
			yield* hr.act({ 'leave_catalog_entry.create': [ask(MONDAY)] });
			yield* t.run_due();
			const { leave_catalog_entry: filed } = yield* storedQuery(t, {
				leave_catalog_entry: { limit: 1 }
			});
			const entry = filed.rows[0]?.id;
			assert.ok(entry !== undefined);
			// another request finds the day taken and a day less; the filed entry, asked again, has its own day back
			const next = yield* asked(hr, [], { month: JULY });
			assert.deepEqual(next.month.find(({ date }) => date === MONDAY)?.taken, ['AM', 'PM']);
			assert.equal(next.types.find(({ code }) => code === 'ANNUAL_LEAVE')?.left, 7);
			assert.match(
				String((yield* asked(hr, wholeDays(MONDAY))).reason),
				/^Leave already covers 2026-07-20\.$/
			);
			const again = yield* asked(hr, wholeDays(MONDAY, '2026-07-22'), { month: JULY, entry });
			assert.deepEqual(
				[again.takes, again.before, again.after, again.reason],
				[2, 8, 6, undefined]
			);
			assert.deepEqual(again.month.find(({ date }) => date === MONDAY)?.taken, []);
			// opened read-only by the person, the filed entry's month says the same with no day asked
			const { month } = yield* asked(yield* worker(t), [], { month: JULY, entry });
			assert.deepEqual(
				[MONDAY, SATURDAY, HOLIDAY].map((day) => month.find(({ date }) => date === day)),
				[
					{ date: MONDAY, blocked: false, taken: [] },
					{ date: SATURDAY, off: 'REST', blocked: true, taken: [] },
					{ date: HOLIDAY, off: 'HOLIDAY', holiday: 'Public', blocked: true, taken: [] }
				]
			);
		}).pipe(Effect.provide(workspace({ seed, now: NOW })))
	);
	it.live(
		'a request that does not fit is refused in the words its save is refused with, for the employee as for HR',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				yield* syncAll(t);
				const weekdays = (from: string) =>
					Array.from({ length: 400 }, (_, index) =>
						DateTime.formatIsoDateUtc(DateTime.add(DateTime.makeUnsafe(from), { days: index }))
					).filter(
						(date) => ![0, 6].includes(DateTime.toPartsUtc(DateTime.makeUnsafe(date)).weekDay)
					);
				for (const by of [yield* payroll(t), yield* worker(t)])
					for (const [days, said] of [
						// a rest day and a public holiday inside the dates
						[wholeDays('2026-07-17', SATURDAY, MONDAY), /^2026-07-18 is a rest day/],
						[wholeDays(MONDAY, HOLIDAY, '2026-07-22'), /^2026-07-21 is a holiday/],
						// over the balance: by today, and by the day taken in the year ahead
						[
							wholeDays(...weekdays('2026-06-01').slice(0, 9)),
							/^ANNUAL_LEAVE: insufficient balance\.$/
						],
						[
							wholeDays(...weekdays('2026-08-10').slice(0, 40)),
							/^ANNUAL_LEAVE: the leave year of \d{4}-\d{2}-\d{2} holds 8 by that day, and 9 are asked of it\.$/
						]
					] as const) {
						const answer = yield* asked(by, days);
						assert.match(String(answer.reason), said);
						const refused = yield* refusal(
							by.act({
								'leave_catalog_entry.create': [
									leaveCreate({
										employment_id: idOf('employment', EMPLOYMENT),
										catalog_code: 'ANNUAL_LEAVE',
										days
									})
								]
							})
						);
						assert.equal(answer.reason, refused.message);
					}
			}).pipe(Effect.provide(workspace({ seed, now: NOW })))
	);
	it.live(
		'a day a closed run paid, inside the dates asked, is counted once: what is left around it is taken',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				yield* syncAll(t);
				const hr = yield* payroll(t);
				const create = (...dates: readonly string[]) =>
					hr.act({
						'leave_catalog_entry.create': [
							leaveCreate({
								employment_id: idOf('employment', EMPLOYMENT),
								catalog_code: 'ANNUAL_LEAVE',
								days: wholeDays(...dates)
							})
						]
					});
				// eight days a year: one is taken on 15 July, and July's run pays it
				yield* create('2026-07-15');
				yield* t.run_due();
				yield* pay(t, '2026-07');
				const left = [
					'2026-07-13',
					'2026-07-14',
					'2026-07-16',
					'2026-07-17',
					MONDAY,
					'2026-07-22',
					'2026-07-23'
				];
				// a day more than is left, around the paid one, is refused in the same words by the call and the save
				const over = yield* asked(hr, wholeDays(...left, '2026-07-24'));
				assert.equal(over.reason, 'ANNUAL_LEAVE: insufficient balance.');
				assert.equal((yield* refusal(create(...left, '2026-07-24'))).message, over.reason);
				// the seven that are left fit: the call says so, and the save takes them
				const fits = yield* asked(hr, wholeDays(...left));
				yield* create(...left);
				assert.deepEqual([fits.takes, fits.before, fits.after, fits.reason], [7, 7, 0, undefined]);
			}).pipe(Effect.provide(workspace({ seed, now: NOW })))
	);
	it.live(
		'leave taken under an earlier stint, inside the dates of a batch, is counted once',
		() => {
			// the worker moved to a second stint on 1 July: their leave year and their balance go on
			const LATER = idOf('employment', uuid(7));
			const moved = {
				...seed,
				employment: [
					...(seed.employment ?? []).map((row) =>
						row.id === EMPLOYMENT
							? {
									...row,
									effective_range: { from: '2025-01-01', to: '2026-06-30' },
									ending: { kind: 'transfer', to: LATER }
								}
							: row
					),
					...(seed.employment ?? []).flatMap((row) =>
						row.id === EMPLOYMENT
							? [{ ...row, id: LATER, effective_range: { from: '2026-07-01', to: null } }]
							: []
					)
				],
				contract_terms: [
					...(seed.contract_terms ?? []),
					{
						...seed.contract_terms?.[0],
						id: uuid(16),
						employment_id: LATER,
						effective_from: '2026-07-01'
					}
				],
				statutory_parameters: [
					...(seed.statutory_parameters ?? []),
					{
						...seed.statutory_parameters?.[0],
						id: uuid(17),
						employment_id: LATER,
						effective_from: '2026-07-01'
					}
				]
			};
			const entry = (employment: Id<'employment'>, ...dates: readonly string[]) =>
				leaveCreate({
					employment_id: employment,
					catalog_code: 'ANNUAL_LEAVE',
					days: wholeDays(...dates)
				});
			return Effect.gen(function* () {
				const t = yield* TestWorkspace;
				yield* syncAll(t);
				const admin = yield* t.as(t.admin);
				// one of the year's eight days was taken in June, under the first stint
				yield* admin.act({
					'leave_catalog_entry.create': [entry(idOf('employment', EMPLOYMENT), '2026-06-10')]
				});
				yield* t.run_due();
				// a batch whose dates run from a colleague's day in June to the worker's seven in July holds that day too
				yield* admin.act({
					'leave_catalog_entry.create': [
						entry(idOf('employment', uuid(906)), '2026-06-01'),
						entry(
							LATER,
							'2026-07-13',
							'2026-07-14',
							'2026-07-15',
							'2026-07-16',
							'2026-07-17',
							MONDAY,
							'2026-07-22'
						)
					]
				});
				yield* t.run_due();
				assert.equal(measureOf(yield* accountsIn(t, uuid(4)), 'leave', 'ANNUAL_LEAVE', 'used'), 8);
			}).pipe(Effect.provide(workspace({ seed: moved, now: NOW })));
		}
	);
	it.live('what is left is counted as the ledger counts it', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			const { types } = yield* asked(yield* payroll(t), []);
			// a row that draws on another has that row's days; hours are days of the agreed eight-hour day
			assert.deepEqual(
				['ANNUAL_LEAVE', 'EMERGENCY_LEAVE', 'TIME_OFF'].map(
					(code) => types.find((type) => type.code === code)?.left
				),
				[3, 3, 1.5]
			);
		}).pipe(Effect.provide(workspace({ seed: counted, now: NOW })))
	);
	it.live('each day of the month shown says why no leave falls on it', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			yield* syncAll(t);
			const { month } = yield* asked(yield* worker(t), [], { month: JULY });
			assert.equal(month.length, 31);
			const day = (date: string) => month.find((one) => one.date === date);
			assert.deepEqual(day(SATURDAY), { date: SATURDAY, off: 'REST', blocked: true, taken: [] });
			assert.deepEqual(day(HOLIDAY), {
				date: HOLIDAY,
				off: 'HOLIDAY',
				holiday: 'Public',
				blocked: true,
				taken: []
			});
			assert.deepEqual(day(MONDAY), { date: MONDAY, blocked: false, taken: [] });
			// a day before the stint began is never the entry's
			const before = yield* asked(yield* worker(t), [], { month: PlainDate.unsafe('2024-12-01') });
			assert.ok(before.month.every(({ blocked }) => blocked));
		}).pipe(Effect.provide(workspace({ seed, now: NOW })))
	);
	it.live(
		'answers a person about themselves and whoever already reads their leave, and nobody else',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				yield* syncAll(t);
				const other = { employment: idOf('employment', uuid(906)) };
				// the worker reads no stint but their own, so the platform finds none to ask about
				const stranger = yield* refusal(asked(yield* worker(t), wholeDays(MONDAY), other));
				assert.equal(stranger.code, 'not_found');
				// HR's controller holds the ordinary companies
				const hr = yield* payroll(t);
				assert.equal((yield* asked(hr, wholeDays(MONDAY), other)).before, 8);
				yield* hr.act({ 'leave_catalog_entry.create': [ask(MONDAY)] });
				yield* t.run_due();
				const { leave_catalog_entry: filed } = yield* storedQuery(t, {
					leave_catalog_entry: { limit: 1 }
				});
				const entry = filed.rows[0]?.id;
				assert.ok(entry !== undefined);
				// L1 oversight reads every company's leave: a manager who opens the filed entry read-only is answered, its
				// month shaded, and so about anyone else
				const manager = yield* t.as(
					t.member(['employee', 'manager'], { id: uuid(89), teams: ['manager'] })
				);
				const { month } = yield* asked(manager, [], { month: JULY, entry });
				assert.deepEqual(
					[MONDAY, SATURDAY, HOLIDAY].map((day) => month.find(({ date }) => date === day)),
					[
						{ date: MONDAY, blocked: false, taken: [] },
						{ date: SATURDAY, off: 'REST', blocked: true, taken: [] },
						{ date: HOLIDAY, off: 'HOLIDAY', holiday: 'Public', blocked: true, taken: [] }
					]
				);
				assert.equal((yield* asked(manager, [], other)).before, 8);
				// who decides the request, the supervisor on the worker's parent team, reads who is off and when, never a
				// balance: they hold no start
				const lead = yield* t.as(
					t.member(['employee', 'supervisor'], { id: uuid(40), teams: ['production_manager'] })
				);
				assert.equal((yield* refusal(asked(lead, [], { month: JULY, entry }))).code, 'forbidden');
				// reading a stint is not being answered: the call names its readers by the policies their teams hold
				const reader = yield* t.as(
					t.member(['requester', 'payroll_execution'], { id: uuid(3), teams: ['employee'] })
				);
				assert.equal(
					keyOf(yield* refusal(asked(reader, wholeDays('2026-07-22'), other))),
					'errors.employee_own_leave_request'
				);
				assert.equal((yield* asked(reader, wholeDays('2026-07-22'))).takes, 1);
			}).pipe(Effect.provide(workspace({ seed: withLead(seed), now: NOW })))
	);
});
