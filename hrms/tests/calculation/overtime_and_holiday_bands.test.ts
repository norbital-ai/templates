// Overtime pays only what the clock verifies of the plan. A published holiday applies by date; the roster says whether the person was due to work. Holiday work pays the
// holiday bands, not the rest-day bands; no work on a holiday is a paid holiday, not an absence. The law pack is only the
// fixture: a test asserts which line a day lands on, and the salary is the fixture's own.
import assert from 'node:assert/strict';
import { describe, it } from '@effect/vitest';
import { TestWorkspace, type Kit } from '@norbital-ai/fuselage-cli/test';
import { Effect, Schema } from 'effect';
import { awardedMinutes } from '../../src/data/model/roster_entry/service/attendance.ts';
import { PayslipBreakdown } from '../../src/data/model/payroll_run/service/payslip_breakdown.ts';
import { run } from '../amendment_kit.ts';
import { idOf } from '../../src/lib/reads.ts';
import {
	ENTITY,
	REST,
	WORK,
	decimalNumber,
	leaveCreate,
	pack,
	uuid,
	workspace,
	storedQuery,
	packTerms
} from '../kit.ts';

const HOLIDAY = '2026-02-08';
const SALARY = 3120;
const terms = (daysPerWeek: number) => ({
	...packTerms(SALARY, 'MANUAL_LABOUR'),
	normal_hours_per_week: daysPerWeek * 8,
	normal_days_per_week: daysPerWeek
});
const seed = (shift: string, hours: number) =>
	pack(
		'ZX',
		'Asia/Kuala_Lumpur',
		terms(5),
		{},
		[{ date: HOLIDAY, shift, hours }],
		[{ date: HOLIDAY, kind: 'PUBLIC_HOLIDAY' }]
	);

const NOW = '2026-02-20T02:00:00.000Z';
/** February's payslip lines of the one person, by code. */
const lines = Effect.fnUntraced(function* (t: Kit) {
	yield* run(t, '2026-02');
	const payslip = (yield* storedQuery(t, { payslip: { limit: 1 } })).payslip.rows[0];
	const breakdown = Schema.decodeUnknownSync(PayslipBreakdown)(payslip?.breakdown);
	return Object.fromEntries(breakdown.lines.map((line) => [line.code, line.amount]));
});
const paid = (shift: string, hours: number) =>
	TestWorkspace.pipe(
		Effect.flatMap(lines),
		Effect.provide(workspace({ seed: seed(shift, hours), now: NOW }))
	);
/** The day was paid on the holiday line. */
const holidayPaid = (paid: { readonly [code: string]: number }) =>
	assert.ok((paid.HOLIDAY_WORK ?? 0) > 0, JSON.stringify(paid));

describe('a holiday on the roster', () => {
	it.live('rest day, worked: holiday bands replace the rest-day bands', () =>
		paid(REST, 8).pipe(
			Effect.map((lines) => {
				holidayPaid(lines);
				assert.equal(lines.REST_DAY_WORK, undefined, JSON.stringify(lines));
			})
		)
	);
	it.live('rest day, not worked: paid holiday, no absence and no automatic OIL', () =>
		paid(REST, 0).pipe(
			Effect.map((lines) => {
				assert.equal(lines.BASIC, SALARY, JSON.stringify(lines));
				assert.equal(lines.HOLIDAY_WORK, undefined, JSON.stringify(lines));
			})
		)
	);
	it.live('working day, worked: holiday bands replace ordinary work', () =>
		paid(WORK, 8).pipe(
			Effect.map((lines) => {
				holidayPaid(lines);
				assert.equal(lines.OVERTIME, undefined, JSON.stringify(lines));
			})
		)
	);
	it.live('working day, not worked: paid holiday, still no absence', () =>
		paid(WORK, 0).pipe(
			Effect.map((lines) => {
				assert.equal(lines.BASIC, SALARY, JSON.stringify(lines));
				assert.equal(lines.HOLIDAY_WORK, undefined, JSON.stringify(lines));
			})
		)
	);
	it.live('a holiday naming one person is theirs alone: a colleague works an ordinary day', () => {
		const base = seed(WORK, 8);
		const [profile] = base.employee_profile ?? [];
		const [day] = base.roster_entry ?? [];
		const two = {
			...base,
			sys_user: [
				...(base.sys_user ?? []),
				{ id: uuid(903), name: 'Second', email: 'second@example.test', kind: 'staff' }
			],
			employee_profile: [
				...(base.employee_profile ?? []),
				{ ...profile, id: uuid(904), user_id: uuid(903), name: 'Second' }
			],
			employee_balance: [
				...(base.employee_balance ?? []),
				{ id: uuid(905), employee_id: uuid(904), account: {} }
			],
			employment: (base.employment ?? []).flatMap((row) => [
				row,
				{ ...row, id: uuid(906), employee_id: uuid(904), employee_number: 'W2' }
			]),
			contract_terms: (base.contract_terms ?? []).flatMap((row) => [
				row,
				{ ...row, id: uuid(908), employment_id: uuid(906) }
			]),
			statutory_parameters: (base.statutory_parameters ?? []).flatMap((row) => [
				row,
				{ ...row, id: uuid(909), employment_id: uuid(906) }
			]),
			roster_entry: [
				...(base.roster_entry ?? []),
				{ ...day, id: uuid(907), employment_id: uuid(906) }
			],
			holiday: (base.holiday ?? []).map((holiday) => ({ ...holiday, employee_id: uuid(4) }))
		};
		return Effect.gen(function* () {
			const t = yield* TestWorkspace;
			yield* run(t, '2026-02');
			const { payslip } = yield* storedQuery(t, { payslip: { limit: 10 } });
			const linesOf = (employment: string) =>
				Object.fromEntries(
					Schema.decodeUnknownSync(PayslipBreakdown)(
						payslip.rows.find((row) => row.employment_id === employment)?.breakdown
					).lines.map((line) => [line.code, line.amount])
				);
			const own = linesOf(uuid(6));
			const colleague = linesOf(uuid(906));
			holidayPaid(own);
			assert.equal(colleague.HOLIDAY_WORK, undefined, JSON.stringify(colleague));
			assert.equal(colleague.OVERTIME, undefined, JSON.stringify(colleague));
		}).pipe(Effect.provide(workspace({ seed: two, now: NOW })));
	});
});

// A holiday kept on a Saturday, with the weekday in lieu given only to those off that Saturday: a six-day week works the
// weekday at its normal rate and keeps the Saturday, a five-day week is on holiday that weekday. Nobody has a roster
// entry on the Saturday, so the gate reads the contract's own week.
describe('a weekday in lieu of a Saturday holiday', () => {
	const SATURDAY = '2026-02-07';
	const WEEKDAY = '2026-02-04';
	const paidOn = (daysPerWeek: number) => {
		const base = pack(
			'ZX',
			'Asia/Kuala_Lumpur',
			terms(daysPerWeek),
			{},
			[{ date: WEEKDAY, shift: WORK, hours: 8 }],
			[]
		);
		const holiday = {
			entity_id: ENTITY,
			kind: 'PUBLIC_HOLIDAY',
			published_at: '2025-12-01T00:00:00.000Z'
		};
		const inLieu = {
			...base,
			holiday: [
				{
					...holiday,
					id: uuid(20),
					date: SATURDAY,
					name: 'Kept on Saturday',
					given_to: 'EVERYONE'
				},
				{
					...holiday,
					id: uuid(21),
					date: WEEKDAY,
					name: 'Off in lieu',
					given_to: 'ONLY_IF_OFF_ON_REPLACED_DATE',
					replaces: SATURDAY
				}
			]
		};
		return TestWorkspace.pipe(
			Effect.flatMap(lines),
			Effect.provide(workspace({ seed: inLieu, now: NOW }))
		);
	};
	it.live('is no holiday for a six-day week, which works the Saturday', () =>
		paidOn(6).pipe(
			Effect.map((lines) => assert.equal(lines.HOLIDAY_WORK, undefined, JSON.stringify(lines)))
		)
	);
	it.live('is the holiday of a five-day week, which is off that Saturday', () =>
		paidOn(5).pipe(Effect.map(holidayPaid))
	);
});

// A swapped week: the roster's day type decides the band, never the weekday it falls on.
describe('a day the roster swapped', () => {
	const swapped = (date: string, shift: string, hours: number, overtime?: number) =>
		TestWorkspace.pipe(
			Effect.flatMap(lines),
			Effect.provide(
				workspace({
					seed: pack(
						'ZX',
						'Asia/Kuala_Lumpur',
						terms(5),
						{},
						[{ date, shift, hours, ...(overtime === undefined ? {} : { overtime }) }],
						[]
					),
					now: NOW
				})
			)
		);
	it.live('a weekday rostered as a rest day and worked pays the rest-day band', () =>
		swapped('2026-02-11', REST, 8).pipe(
			Effect.map((paid) => {
				assert.ok((paid.REST_DAY_WORK ?? 0) > 0, JSON.stringify(paid));
				assert.equal(paid.OVERTIME, undefined, JSON.stringify(paid));
			})
		)
	);
	it.live(
		'a Saturday rostered as a working day pays its planned overtime at the workday band',
		() =>
			swapped('2026-02-14', WORK, 10, 2).pipe(
				Effect.map((paid) => {
					assert.ok((paid.OVERTIME ?? 0) > 0, JSON.stringify(paid));
					assert.equal(paid.REST_DAY_WORK, undefined, JSON.stringify(paid));
				})
			)
	);
});

describe('an overtime award', () => {
	const at = (clock: string) => Date.parse(`2026-03-02T${clock}:00+08:00`);
	const span = (from: string, to: string) => ({ start: at(from), end: at(to) });
	const plan = [span('17:30', '19:30')];

	it('pays nothing the clock does not verify', () => {
		assert.equal(awardedMinutes(plan, []), 0);
		assert.equal(awardedMinutes([], [span('08:30', '21:00')]), 0);
	});

	it('pays the plan once the clock covers all of it, never more', () => {
		assert.equal(awardedMinutes(plan, [span('08:30', '21:00')]), 120);
		assert.equal(awardedMinutes(plan, [span('17:30', '19:30')]), 120);
	});

	it('pays the clocked minutes of a plan the clock does not cover', () => {
		assert.equal(awardedMinutes(plan, [span('08:30', '18:29')]), 59);
		assert.equal(awardedMinutes(plan, [span('08:30', '19:29')]), 119);
	});

	it('counts only the planned hours the clock overlaps', () => {
		assert.equal(awardedMinutes(plan, [span('06:00', '17:30')]), 0);
	});
});

describe('full-month unpaid leave with a gazetted public holiday', () => {
	// November 2026: 30 days, Sun 8 Nov Deepavali + Mon 9 Nov Deepavali (in lieu, replaces 8 Nov) = 1 gazetted holiday.
	const NOV_HOLIDAYS = [
		{
			id: uuid(20),
			entity_id: ENTITY,
			date: '2026-11-08',
			name: 'Deepavali',
			kind: 'PUBLIC_HOLIDAY',
			given_to: 'EVERYONE',
			published_at: '2025-12-01T00:00:00.000Z'
		},
		{
			id: uuid(21),
			entity_id: ENTITY,
			date: '2026-11-09',
			name: 'Deepavali (in lieu)',
			kind: 'SUBSTITUTE',
			replaces: '2026-11-08',
			given_to: 'ONLY_IF_OFF_ON_REPLACED_DATE',
			published_at: '2025-12-01T00:00:00.000Z'
		}
	];
	const novSeed = (
		code: string,
		zone: string,
		days: readonly { readonly date: string; readonly shift: string; readonly hours: number }[] = []
	) => ({
		...pack(code, zone, packTerms(3000), {}, days, []),
		holiday: NOV_HOLIDAYS
	});
	const NOV_WORKDAYS_EX_PH = [
		'2026-11-02',
		'2026-11-03',
		'2026-11-04',
		'2026-11-05',
		'2026-11-06',
		'2026-11-10',
		'2026-11-11',
		'2026-11-12',
		'2026-11-13',
		'2026-11-16',
		'2026-11-17',
		'2026-11-18',
		'2026-11-19',
		'2026-11-20',
		'2026-11-23',
		'2026-11-24',
		'2026-11-25',
		'2026-11-26',
		'2026-11-27',
		'2026-11-30'
	];

	const fullMonthNpl = (t: Kit) =>
		t.as(t.admin).pipe(
			Effect.flatMap((caller) =>
				caller.act({
					'leave_catalog_entry.create': [
						leaveCreate({
							entity_id: ENTITY,
							employment_id: idOf('employment', uuid(6)),
							catalog_code: 'NPL',
							days: NOV_WORKDAYS_EX_PH.flatMap((date) => [
								{ date, part: 'AM' as const },
								{ date, part: 'PM' as const }
							])
						})
					]
				})
			)
		);

	it.live(
		'A paid holiday rule preserves 1 paid public holiday (deduplicating replacement pair) on full-month approved NPL',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				yield* fullMonthNpl(t);
				yield* t.run_due();
				yield* run(t, '2026-11');
				const slip = (yield* storedQuery(t, { payslip: { limit: 1 } })).payslip.rows[0];
				assert.ok(slip);
				// 3000 / 30 = 100.00 for the single Deepavali PH; rest of month (29 days = 2900) deducted
				assert.equal(decimalNumber(slip.gross_earnings), 100);
			}).pipe(
				Effect.provide(
					workspace({
						seed: novSeed('ZH', 'Asia/Kuala_Lumpur'),
						now: '2026-11-25T02:00:00.000Z'
					})
				)
			)
	);

	it.live(
		'The same rule forfeits the public holiday when the full-month absence is unapproved ABS without consent',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				yield* run(t, '2026-11');
				const slip = (yield* storedQuery(t, { payslip: { limit: 1 } })).payslip.rows[0];
				assert.ok(slip);
				assert.equal(decimalNumber(slip.gross_earnings), 0);
			}).pipe(
				Effect.provide(
					workspace({
						seed: novSeed('ZH', 'Asia/Kuala_Lumpur', [
							{ date: '2026-11-01', shift: REST, hours: 0 }
						]),
						now: '2026-11-25T02:00:00.000Z'
					})
				)
			)
	);

	it.live(
		'The base rule pays 0 on full-month approved NPL even when a public holiday falls in the month',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				yield* fullMonthNpl(t);
				yield* t.run_due();
				yield* run(t, '2026-11');
				const slip = (yield* storedQuery(t, { payslip: { limit: 1 } })).payslip.rows[0];
				assert.ok(slip);
				assert.equal(decimalNumber(slip.gross_earnings), 0);
			}).pipe(
				Effect.provide(
					workspace({
						seed: novSeed('ZZ', 'Asia/Singapore'),
						now: '2026-11-25T02:00:00.000Z'
					})
				)
			)
	);
});
