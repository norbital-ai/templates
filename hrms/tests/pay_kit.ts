// What the tests of a run and of the months closed before it share: drafting and closing a run, reading a payslip and
// what it carries for an earlier period.
import assert from 'node:assert/strict';
import { Instant, PlainDate, type Id } from '@norbital-ai/fuselage';
import type { Kit } from '@norbital-ai/fuselage-cli/test';
import { Effect, Schema } from 'effect';
import { PayslipBreakdown } from '../src/data/model/payroll_run/service/payslip_breakdown.ts';
import { idOf } from '../src/lib/reads.ts';
import { ENTITY, WORK, current, pack, packTerms, storedQuery, uuid } from './kit.ts';

export const dates = (month: string) => {
	const last = new Date(
		Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)
	).getUTCDate();
	return Array.from(
		{ length: last },
		(_, index) => `${month}-${String(index + 1).padStart(2, '0')}`
	);
};
/** A month's days but its Sundays. */
export const working = (month: string) =>
	dates(month).filter((date) => new Date(`${date}T00:00:00Z`).getUTCDay() !== 0);

/** Lets everything that is due finish: what a change starts, ten seconds after it, and every step that follows. */
export const settled = (t: Kit) =>
	Effect.gen(function* () {
		for (let step = 0; step < 120; step++) {
			yield* t.run_due();
			if (yield* t.quiet('payroll_calculation')) return;
			t.clock.advance('10s');
		}
		assert.fail('the runs are never done');
	});
/** A draft for a period, worked out. A company with several pay groups names the one it pays. */
export const run = (t: Kit, period: string, group?: string, entity: string = ENTITY) =>
	Effect.gen(function* () {
		// a run is closed once its cycle has begun: a test that runs a month ahead is taken to its first day
		const begins = `${period.slice(0, 7)}-01T02:00:00.000Z`;
		if (t.clock.now() < begins) t.clock.set(begins);
		const { records } = yield* (yield* t.as(t.admin)).act({
			'payroll_run.create': [
				{
					entity_id: idOf('entity', entity),
					period,
					kind: 'ON_CYCLE',
					...(group === undefined ? {} : { pay_group_id: idOf('pay_group', group) })
				}
			]
		});
		yield* settled(t);
		const [made] = records;
		assert.ok(made !== undefined, `the ${period} run`);
		return yield* current(t, 'payroll_run', idOf('payroll_run', made.id));
	});
/** Where a run stands. */
export const stateOf = (t: Kit, { id }: { readonly id: Id<'payroll_run'> }) =>
	storedQuery(t, {
		payroll_run: { where: { id: { eq: id } }, fields: ['state'], limit: 1 }
	}).pipe(Effect.map(({ payroll_run }) => payroll_run.rows[0]?.state));
/** A draft closed, once whatever changed since is in it. */
export const closed = (t: Kit, draft: { readonly id: Id<'payroll_run'> }) =>
	Effect.gen(function* () {
		yield* settled(t);
		yield* (yield* t.as(t.admin)).act({
			'payroll_run.update': [
				{ target: yield* current(t, 'payroll_run', draft.id), set: { state: 'CLOSED' } }
			]
		});
		yield* settled(t);
	});
/** A closed run taken back, worked out again. */
export const reopened = (t: Kit, ran: { readonly id: Id<'payroll_run'> }) =>
	Effect.gen(function* () {
		yield* settled(t);
		yield* (yield* t.as(t.admin)).act({
			'payroll_run.update': [
				{ target: yield* current(t, 'payroll_run', ran.id), set: { state: 'PREPARING' } }
			]
		});
		yield* settled(t);
	});
/** An on-cycle run for a period, closed. */
export const pay = (t: Kit, period: string, group?: string, entity: string = ENTITY) =>
	Effect.gen(function* () {
		const made = yield* run(t, period, group, entity);
		yield* closed(t, made);
		return made;
	});
/** The one payslip of a period (the first person's, or the named one's). */
export const slip = (t: Kit, period: string, employee?: string) =>
	Effect.gen(function* () {
		const { payslip } = yield* storedQuery(t, {
			payslip: { where: { period: { eq: period } }, limit: 100 }
		});
		const row = payslip.rows.find((one) => employee === undefined || one.employee_id === employee);
		assert.ok(row !== undefined, `the ${period} payslip`);
		return {
			net: Number(row.net_pay),
			breakdown: Schema.decodeUnknownSync(PayslipBreakdown)(row.breakdown)
		};
	});
/** A run deleted. */
export const dropped = (t: Kit, ran: { readonly id: Id<'payroll_run'> }) =>
	Effect.gen(function* () {
		yield* (yield* t.as(t.admin)).act({
			'payroll_run.delete': [{ target: yield* current(t, 'payroll_run', ran.id) }]
		});
		yield* settled(t);
	});
/** An off-cycle run that puts these people's closed months right: a draft, worked out. */
export const corrected = (t: Kit, period: string, ...people: readonly string[]) =>
	Effect.gen(function* () {
		const { records } = yield* (yield* t.as(t.admin)).act({
			'payroll_run.create': [
				{
					entity_id: ENTITY,
					period,
					kind: 'OFF_CYCLE',
					people: people.map((person) => idOf('employee_profile', person))
				}
			]
		});
		yield* settled(t);
		const [made] = records;
		assert.ok(made !== undefined, `the off-cycle run in ${period}`);
		return yield* current(t, 'payroll_run', idOf('payroll_run', made.id));
	});
export const signed = (line: { readonly direction: string; readonly amount: number }) =>
	line.direction === 'DEDUCT' ? -line.amount : line.amount;
export const cents = (value: number) => Number(value.toFixed(2));
const groupedLines = (
	lines: readonly {
		readonly code: string;
		readonly party: string;
		readonly direction: string;
		readonly amount: number;
	}[]
) => {
	const totals = new Map<string, number>();
	for (const line of lines) {
		const key = `${line.code}/${line.party}`;
		totals.set(key, (totals.get(key) ?? 0) + signed(line));
	}
	return Object.fromEntries(
		[...totals]
			.map(([key, value]) => [key, cents(value)] as const)
			.filter(([, value]) => value !== 0)
	);
};
/** A payslip's lines by code and party, signed: these pick which. */
export type Pick = (breakdown: PayslipBreakdown) => Readonly<Record<string, number>>;
/** Its own lines: nothing carried, no back pay from earlier periods. */
export const own: Pick = ({ lines }) =>
	groupedLines(
		lines.filter((line) => line.period === undefined && line.back_pay_period === undefined)
	);
/** Its signing month's back pay, of all earlier periods or the one named. */
export const backPay =
	(earned?: string): Pick =>
	({ lines }) =>
		groupedLines(
			lines.filter(
				(line) =>
					line.period === undefined &&
					line.back_pay_period !== undefined &&
					(earned === undefined || line.back_pay_period === earned)
			)
		);
/** What it carries for one earlier period. */
export const carried =
	(period: string): Pick =>
	({ lines }) =>
		groupedLines(lines.filter((line) => line.period === period));
/** What it carries for one earlier period's own lines, its back pay left out. */
export const carriedOwn =
	(period: string): Pick =>
	({ lines }) =>
		groupedLines(
			lines.filter((line) => line.period === period && line.back_pay_period === undefined)
		);
/** What it carries for one earlier signing period's back pay, of any earlier period or the one named. */
export const carriedBackPay =
	(period: string, earned?: string): Pick =>
	({ lines }) =>
		groupedLines(
			lines.filter(
				(line) =>
					line.period === period &&
					line.back_pay_period !== undefined &&
					(earned === undefined || line.back_pay_period === earned)
			)
		);
/** Every line payslips hold, own and carried, summed by code and party: what was paid in all. */
export const inAll = (breakdowns: readonly PayslipBreakdown[]) =>
	Object.fromEntries(
		Object.entries(groupedLines(breakdowns.flatMap(({ lines }) => lines))).toSorted(([a], [b]) =>
			a.localeCompare(b)
		)
	);

/** A payslip's own lines (nothing carried or back pay from earlier periods), signed, by code and party. */
export const ownLines = (t: Kit, period: string, employee?: string) =>
	slip(t, period, employee).pipe(Effect.map(({ breakdown }) => own(breakdown)));
/** A payslip's signing-month back-pay lines (all earlier periods, or one named earlier period), signed, by code and party. */
export const backPayFor = (t: Kit, on: string, earned?: string, employee?: string) =>
	slip(t, on, employee).pipe(Effect.map(({ breakdown }) => backPay(earned)(breakdown)));
/** What a payslip carries for one earlier period, signed, by code and party. */
export const carriedFor = (t: Kit, on: string, period: string, employee?: string) =>
	slip(t, on, employee).pipe(Effect.map(({ breakdown }) => carried(period)(breakdown)));
/** What a payslip carries for one earlier period's own lines (excluding its back-pay lines). */
export const carriedOwnFor = (t: Kit, on: string, period: string, employee?: string) =>
	slip(t, on, employee).pipe(Effect.map(({ breakdown }) => carriedOwn(period)(breakdown)));
/** What a payslip carries for one earlier signing period's back-pay lines of a given earlier period. */
export const carriedBackPayFor = (
	t: Kit,
	on: string,
	period: string,
	earned?: string,
	employee?: string
) =>
	slip(t, on, employee).pipe(
		Effect.map(({ breakdown }) => carriedBackPay(period, earned)(breakdown))
	);
/** Net pay over these periods. */
export const net = (t: Kit, ...periods: readonly string[]) =>
	Effect.forEach(periods, (period) => slip(t, period)).pipe(
		Effect.map((slips) => cents(slips.reduce((total, one) => total + one.net, 0)))
	);
/** Every line these periods' payslips hold, own and carried, summed by code and party: what was paid in all. */
export const paidInAll = (t: Kit, ...periods: readonly string[]) =>
	Effect.forEach(periods, (period) => slip(t, period)).pipe(
		Effect.map((slips) => inAll(slips.map(({ breakdown }) => breakdown)))
	);

// One person on the test rule set, paid by the month: the fixture most of these tests correct.
export const EMPLOYMENT = idOf('employment', uuid(6));
/** These months on the roster, eight hours a working day; `overtime` keys two more hours on one day. */
export const rostered = (months: readonly string[], overtime?: string, rate = 2800, code = 'ZX') =>
	pack(
		code,
		'Asia/Kuala_Lumpur',
		{ ...packTerms(rate, 'MANUAL_LABOUR'), normal_hours_per_week: 45, normal_days_per_week: 6 },
		{},
		months
			.flatMap(working)
			.map((date) =>
				date === overtime
					? { date, shift: WORK, hours: 10, overtime: 2 }
					: { date, shift: WORK, hours: 8 }
			),
		[]
	);
/** `rostered` on the neutral test law (`seed/test/jurisdiction/ZZ`): for a test that asserts no figure of a real law. */
export const rosteredNeutral = (months: readonly string[], overtime?: string, rate?: number) =>
	rostered(months, overtime, rate, 'ZZ');
/** Two hours of overtime keyed on a roster day that had none. */
export const overtimeKeyed = (t: Kit, date: string) =>
	Effect.gen(function* () {
		const { roster_entry } = yield* storedQuery(t, {
			roster_entry: { where: { work_date: { eq: PlainDate.unsafe(date) } }, limit: 1 }
		});
		const [day] = roster_entry.rows;
		assert.ok(day !== undefined);
		yield* (yield* t.as(t.admin)).act({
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
		});
	});
/** A medical claim HR keys for the person; answers its id. */
export const claimed = (t: Kit, quantity: number, on: string) =>
	Effect.gen(function* () {
		yield* (yield* t.as(t.admin)).act({
			'claim_catalog_entry.create': [
				{
					entity_id: ENTITY,
					employment_id: EMPLOYMENT,
					catalog_code: 'MEDICAL_CLAIM',
					quantity: String(quantity),
					incurred_on: PlainDate.unsafe(on)
				}
			]
		});
		yield* settled(t);
		const { claim_catalog_entry } = yield* storedQuery(t, {
			claim_catalog_entry: { where: { incurred_on: { eq: PlainDate.unsafe(on) } }, limit: 10 }
		});
		const [made] = claim_catalog_entry.rows;
		assert.ok(made !== undefined);
		return made.id;
	});
