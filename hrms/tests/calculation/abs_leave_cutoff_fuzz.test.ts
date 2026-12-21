// Adversarial & PRNG fuzz tests for assumed-worked -> ABS, late clock-in fixes,
// pre-approved & walk-in MEDICAL_LEAVE / ANNUAL_LEAVE / NPL, ABS <-> MC <-> NPL conversions,
// cross-cutoff salary raises on ABS, and office-worker single-day roster ABS under mid-month cutoffs.
import assert from 'node:assert/strict';
import { describe, it } from '@effect/vitest';
import { Instant, PlainDate } from '@norbital-ai/fuselage';
import { TestWorkspace, type Kit } from '@norbital-ai/fuselage-cli/test';
import { Effect } from 'effect';
import type { PayslipBreakdown } from '../../src/data/model/payroll_run/service/payslip_breakdown.ts';
import { idOf, objectValue } from '../../src/lib/reads.ts';
import { dates, pay, slip } from '../amendment_kit.ts';
import { verify } from '../integrity_oracle.ts';
import {
	ENTITY,
	REST,
	WORK,
	leaveCreate,
	pack,
	packTerms,
	storedQuery,
	storedReader,
	syncAll,
	uuid,
	wholeDays,
	workspace
} from '../kit.ts';

const EMPLOYMENT = idOf('employment', uuid(6));
const SALARY = 3000;
type Seed = ReturnType<typeof pack>;

const must = <T>(value: T | undefined, label = 'value'): T => {
	if (value === undefined) throw new Error(`Expected ${label}`);
	return value;
};

const weekend = (date: string) => [0, 6].includes(new Date(`${date}T00:00:00Z`).getUTCDay());
const weekdays = (month: string, exclude: readonly string[] = []) =>
	dates(month).filter((date) => !weekend(date) && !exclude.includes(date));

const at = (date: string, clock: string) =>
	Instant.unsafe(new Date(`${date}T${clock}:00+08:00`).toISOString());
const shiftSpan = (date: string) => [{ start: at(date, '08:00'), end: at(date, '16:00') }];

const withCutoff = (base: Seed, pay_cutoff_day: number): Seed => ({
	...base,
	pay_group: (base.pay_group ?? []).map((row) => ({
		...row,
		payment_schedule: { ...objectValue(row.payment_schedule), pay_cutoff_day }
	}))
});

const baseSeed = (salary = SALARY): Seed =>
	withCutoff(pack('MY', 'Asia/Kuala_Lumpur', packTerms(salary, 'MANUAL_LABOUR'), {}, [], []), 21);

const seedRosterWindow = (from: string, to: string, absentDates: readonly string[] = []) => {
	const absSet = new Set(absentDates);
	const out: {
		employment_id: ReturnType<typeof idOf<'employment'>>;
		work_date: PlainDate;
		shift_definition_id: ReturnType<typeof idOf<'shift_definition'>>;
		actual_worked_intervals: { start: Instant; end: Instant }[];
	}[] = [];
	const start = new Date(`${from}T00:00:00Z`);
	const end = new Date(`${to}T00:00:00Z`);
	for (let d = new Date(start); d <= end; d.setUTCDate(d.getUTCDate() + 1)) {
		const date = d.toISOString().slice(0, 10);
		const isWknd = weekend(date);
		out.push({
			employment_id: EMPLOYMENT,
			work_date: PlainDate.unsafe(date),
			shift_definition_id: idOf('shift_definition', isWknd ? REST : WORK),
			actual_worked_intervals: isWknd || absSet.has(date) ? [] : shiftSpan(date)
		});
	}
	return out;
};

const createRosterWindow = (
	t: Kit,
	from: string,
	to: string,
	absentDates: readonly string[] = []
) =>
	t.as(t.admin).pipe(
		Effect.andThen((caller) =>
			caller.act({
				'roster_entry.create': seedRosterWindow(from, to, absentDates)
			})
		),
		Effect.andThen(t.run_due())
	);

const setRosterClock = (t: Kit, workDate: string, clocked: boolean) =>
	Effect.gen(function* () {
		const found = yield* storedQuery(t, {
			roster_entry: {
				where: { employment_id: { eq: EMPLOYMENT }, work_date: { eq: PlainDate.unsafe(workDate) } },
				fields: ['id', 'revision']
			}
		});
		const row = must(found.roster_entry.rows[0], `roster_entry on ${workDate}`);
		const caller = yield* t.as(t.admin);
		yield* caller.act({
			'roster_entry.update': [
				{
					target: { id: idOf('roster_entry', row.id), revision: row.revision },
					set: { actual_worked_intervals: clocked ? shiftSpan(workDate) : [] }
				}
			]
		});
		yield* t.run_due();
	});

const fileLeave = (t: Kit, catalog_code: string, days: readonly string[]) =>
	t.as(t.admin).pipe(
		Effect.andThen((caller) =>
			caller.act({
				'leave_catalog_entry.create': [
					leaveCreate({
						entity_id: ENTITY,
						employment_id: EMPLOYMENT,
						catalog_code,
						days: wholeDays(...days)
					})
				]
			})
		),
		Effect.andThen(t.run_due())
	);

const listLeaves = (t: Kit) =>
	storedQuery(t, {
		leave_catalog_entry: {
			where: { employment_id: { eq: EMPLOYMENT } },
			fields: ['id', 'revision', 'catalog_code', 'payroll_run_id'],
			leave_catalog_entry_day: { fields: ['id', 'incurred_on', 'part', 'payroll_run_id'] }
		}
	}).pipe(Effect.map((r) => r.leave_catalog_entry.rows));

const checkpointOf = (bd: PayslipBreakdown, code: string) =>
	bd.checkpoints.find((s) => s.code === code)?.value ?? Number.NaN;

const assertOracleClean = (t: Kit, today: string) =>
	Effect.gen(function* () {
		const found = yield* verify(storedReader(t), today);
		const hard = found.filter((f) => f.invariant.startsWith('H'));
		assert.deepEqual(hard, [], `Expected 0 hard oracle findings, got: ${JSON.stringify(hard)}`);
	});

const mulberry32 = (seed: number) => {
	let a = seed >>> 0;
	return () => {
		a |= 0;
		a = (a + 0x6d2b79f5) | 0;
		let t = Math.imul(a ^ (a >>> 15), 1 | a);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
};

describe('ABS, pre-approved MC, and post-cutoff attendance/leave corrections', () => {
	it.live(
		'A1: paid April assuming worked 21-30 Apr -> actually ABS on 22-24 Apr -> May deducts 3x Apr divisor (3000/30 = RM300)',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				yield* syncAll(t);

				yield* createRosterWindow(t, '2026-03-21', '2026-04-20');
				yield* pay(t, '2026-04');
				const apr = yield* slip(t, '2026-04');
				assert.equal(checkpointOf(apr.breakdown, 'PRORATED'), 3000);
				assert.equal(checkpointOf(apr.breakdown, 'PAID_BASIC'), 3000);

				yield* createRosterWindow(t, '2026-04-21', '2026-05-20', [
					'2026-04-22',
					'2026-04-23',
					'2026-04-24'
				]);
				yield* pay(t, '2026-05');
				const may = yield* slip(t, '2026-05');

				assert.equal(checkpointOf(may.breakdown, 'PRORATED'), 2700);
				assert.equal(checkpointOf(may.breakdown, 'PAID_BASIC'), 2700);
				assert.equal(may.breakdown.lines.filter((l) => l.period === '2026-04').length, 0);
				yield* assertOracleClean(t, '2026-05-31');
			}).pipe(Effect.provide(workspace({ seed: baseSeed(), now: '2026-05-25T02:00:00.000Z' })))
	);

	it.live(
		'A2: cross-cutoff ABS on 22-24 Apr with 1 May salary raise (2000 -> 3000) — check salary basis on Apr ABS!',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				yield* syncAll(t);
				yield* createRosterWindow(t, '2026-03-21', '2026-04-20');
				yield* pay(t, '2026-04');

				const admin = yield* t.as(t.admin);
				yield* admin.act({
					'contract_terms.create': [
						{
							employment_id: EMPLOYMENT,
							effective_from: PlainDate.make('2026-05-01'),
							signed_on: PlainDate.make('2026-05-01'),
							rate: { unit: 'MONTHLY', amount: 3000 }
						}
					]
				});
				yield* t.run_due();

				yield* createRosterWindow(t, '2026-04-21', '2026-05-20', [
					'2026-04-22',
					'2026-04-23',
					'2026-04-24'
				]);
				yield* pay(t, '2026-05');
				const may = yield* slip(t, '2026-05');

				// Expected: May basic 3000 minus 3 * (2000 / 30 = 66.67) = 2799.99 (NOT 3 * 100 = 2700!)
				assert.equal(checkpointOf(may.breakdown, 'PRORATED'), 2799.99);
			}).pipe(Effect.provide(workspace({ seed: baseSeed(2000), now: '2026-05-25T02:00:00.000Z' })))
	);

	it.live(
		'A3 & A4: in-window ABS discovered late (10 Apr punch removed) & missed punch fixed late (15 Apr & 23 Apr)',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				yield* syncAll(t);

				yield* createRosterWindow(t, '2026-03-21', '2026-04-20', ['2026-04-15']);
				yield* pay(t, '2026-04');
				assert.equal(checkpointOf((yield* slip(t, '2026-04')).breakdown, 'PRORATED'), 2900);

				// After Apr PAID: 10 Apr punch removed (ABS) & 15 Apr punch added (fixed!)
				yield* setRosterClock(t, '2026-04-10', false);
				yield* setRosterClock(t, '2026-04-15', true);

				yield* createRosterWindow(t, '2026-04-21', '2026-05-20', ['2026-04-23']);
				yield* pay(t, '2026-05');
				const may = yield* slip(t, '2026-05');
				assert.equal(checkpointOf(may.breakdown, 'PRORATED'), 2900);
				assert.equal(may.breakdown.lines.filter((l) => l.period === '2026-04').length, 0);

				// After May PAID: 23 Apr punch added (fixed!)
				yield* setRosterClock(t, '2026-04-23', true);
				yield* createRosterWindow(t, '2026-05-21', '2026-06-20');
				yield* pay(t, '2026-06');
				const jun = yield* slip(t, '2026-06');

				const mayCarried = jun.breakdown.lines.filter(
					(l) => l.period === '2026-05' && l.party === 'EMPLOYEE'
				);
				assert.ok(mayCarried.length > 0, 'June must carry May refund for fixed 23 Apr punch');
				const basicRefund = mayCarried
					.filter((l) => l.subtotal === 'PRORATED' || l.code === 'BASIC')
					.reduce((s, l) => s + (l.direction === 'ADD' ? l.amount : -l.amount), 0);
				assert.equal(Math.round(basicRefund * 100), 10000);
				yield* assertOracleClean(t, '2026-06-30');
			}).pipe(Effect.provide(workspace({ seed: baseSeed(), now: '2026-06-25T02:00:00.000Z' })))
	);

	it.live(
		'A5: ABS deducted in April (10 Apr) and May (23 Apr) -> employee brings MC late after PAID -> exact refunds!',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				yield* syncAll(t);

				yield* createRosterWindow(t, '2026-03-21', '2026-04-20', ['2026-04-10']);
				yield* pay(t, '2026-04');
				assert.equal(checkpointOf((yield* slip(t, '2026-04')).breakdown, 'PRORATED'), 2900);

				// Late MC for 10 Apr approved after Apr PAID
				yield* fileLeave(t, 'MEDICAL_LEAVE', ['2026-04-10']);

				yield* createRosterWindow(t, '2026-04-21', '2026-05-20', ['2026-04-23']);
				yield* pay(t, '2026-05');
				const may = yield* slip(t, '2026-05');
				assert.equal(checkpointOf(may.breakdown, 'PRORATED'), 2900);
				const aprCarry = may.breakdown.lines.filter(
					(l) => l.period === '2026-04' && l.party === 'EMPLOYEE'
				);
				assert.ok(
					aprCarry.length > 0,
					`Expected April refund in May, got ${JSON.stringify(may.breakdown.lines)}`
				);

				// Late MC for 23 Apr approved after May PAID
				yield* fileLeave(t, 'MEDICAL_LEAVE', ['2026-04-23']);
				yield* createRosterWindow(t, '2026-05-21', '2026-06-20');
				yield* pay(t, '2026-06');
				const jun = yield* slip(t, '2026-06');
				const mayCarry = jun.breakdown.lines.filter(
					(l) => l.period === '2026-05' && l.party === 'EMPLOYEE'
				);
				assert.ok(
					mayCarry.length > 0,
					`Expected May refund in June, got ${JSON.stringify(jun.breakdown.lines)}`
				);

				// Verify 3-month total gross paid equals 3 full months (RM9,000.00 exact: both -100 ABS refunded!)
				const apr = yield* slip(t, '2026-04');
				const carriedGross = (bd: PayslipBreakdown) =>
					bd.lines
						.filter(
							(l) =>
								l.period !== undefined &&
								l.party === 'EMPLOYEE' &&
								l.source !== 'statutory_contribution_catalog'
						)
						.reduce((s, l) => s + (l.direction === 'ADD' ? l.amount : -l.amount), 0);
				const totalGross =
					checkpointOf(apr.breakdown, 'PAID_BASIC') +
					checkpointOf(may.breakdown, 'PAID_BASIC') +
					carriedGross(may.breakdown) +
					checkpointOf(jun.breakdown, 'PAID_BASIC') +
					carriedGross(jun.breakdown);
				assert.equal(Math.round(totalGross * 100), 900000);
				yield* assertOracleClean(t, '2026-06-30');
			}).pipe(Effect.provide(workspace({ seed: baseSeed(), now: '2026-06-25T02:00:00.000Z' })))
	);

	it.live(
		'A6 & A7: pre-approved MC ahead of time on 22-24 Apr -> paid 100% -> later rejected/converted to NPL or deleted (-> ABS)',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				yield* syncAll(t);

				yield* fileLeave(t, 'MEDICAL_LEAVE', ['2026-04-22', '2026-04-23', '2026-04-24']);
				yield* createRosterWindow(t, '2026-03-21', '2026-04-20');
				yield* pay(t, '2026-04');
				assert.equal(checkpointOf((yield* slip(t, '2026-04')).breakdown, 'PAID_BASIC'), 3000);

				yield* createRosterWindow(t, '2026-04-21', '2026-05-20', [
					'2026-04-22',
					'2026-04-23',
					'2026-04-24'
				]);
				yield* pay(t, '2026-05');
				const may = yield* slip(t, '2026-05');
				assert.equal(checkpointOf(may.breakdown, 'PRORATED'), 3000);
				assert.equal(checkpointOf(may.breakdown, 'PAID_BASIC'), 3000);

				// After May PAID: MC rejected -> converted to NPL!
				const leaves = yield* listLeaves(t);
				const mc = must(leaves[0], 'MC leave');
				const admin = yield* t.as(t.admin);
				yield* admin.act({
					'leave_catalog_entry.update': [
						{
							target: { id: idOf('leave_catalog_entry', mc.id), revision: mc.revision },
							set: { catalog_code: 'NPL' }
						}
					]
				});
				yield* t.run_due();

				yield* createRosterWindow(t, '2026-05-21', '2026-06-20');
				yield* pay(t, '2026-06');
				const jun = yield* slip(t, '2026-06');

				const nplLines = jun.breakdown.lines.filter(
					(l) => l.code === 'NPL' && l.party === 'EMPLOYEE'
				);
				const netNpl = nplLines.reduce(
					(s, l) => s + (l.direction === 'DEDUCT' ? l.amount : -l.amount),
					0
				);
				assert.equal(Math.round(netNpl * 100), 30000);
				yield* assertOracleClean(t, '2026-06-30');
			}).pipe(Effect.provide(workspace({ seed: baseSeed(), now: '2026-06-25T02:00:00.000Z' })))
	);

	it.live(
		'A7b: pre-approved MC on 22-24 Apr -> deleted after May PAID (no clock-in on roster) -> becomes ABS in May -> June deducts -300 ONCE!',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				yield* syncAll(t);

				yield* fileLeave(t, 'MEDICAL_LEAVE', ['2026-04-22', '2026-04-23', '2026-04-24']);
				yield* createRosterWindow(t, '2026-03-21', '2026-04-20');
				yield* pay(t, '2026-04');

				yield* createRosterWindow(t, '2026-04-21', '2026-05-20', [
					'2026-04-22',
					'2026-04-23',
					'2026-04-24'
				]);
				yield* pay(t, '2026-05');
				assert.equal(checkpointOf((yield* slip(t, '2026-05')).breakdown, 'PRORATED'), 3000);

				// Delete MC after May PAID -> 22-24 Apr now has WORK shift & empty clock -> ABS in May!
				const leaves = yield* listLeaves(t);
				const mc = must(leaves[0], 'MC leave');
				const admin = yield* t.as(t.admin);
				yield* admin.act({
					'leave_catalog_entry.delete': [
						{ target: { id: idOf('leave_catalog_entry', mc.id), revision: mc.revision } }
					]
				});
				yield* t.run_due();

				yield* createRosterWindow(t, '2026-05-21', '2026-06-20');
				yield* pay(t, '2026-06');
				const jun = yield* slip(t, '2026-06');
				const mayBasicDelta = jun.breakdown.lines
					.filter(
						(l) =>
							l.period === '2026-05' &&
							l.party === 'EMPLOYEE' &&
							(l.subtotal === 'PRORATED' || l.code === 'BASIC')
					)
					.reduce((s, l) => s + (l.direction === 'ADD' ? l.amount : -l.amount), 0);
				assert.equal(Math.round(mayBasicDelta * 100), -30000);
				yield* assertOracleClean(t, '2026-06-30');
			}).pipe(Effect.provide(workspace({ seed: baseSeed(), now: '2026-06-25T02:00:00.000Z' })))
	);

	it.live(
		'A8: pre-approved NPL on 22-24 Apr (deducted in Apr) -> converted to MC after Apr PAID -> refunded in May & NOT ABS in May!',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				yield* syncAll(t);

				yield* fileLeave(t, 'NPL', ['2026-04-22', '2026-04-23', '2026-04-24']);
				yield* createRosterWindow(t, '2026-03-21', '2026-04-20');
				yield* pay(t, '2026-04');
				assert.equal(checkpointOf((yield* slip(t, '2026-04')).breakdown, 'PAID_BASIC'), 2700);

				const leaves = yield* listLeaves(t);
				const npl = must(leaves[0], 'NPL leave');
				const admin = yield* t.as(t.admin);
				yield* admin.act({
					'leave_catalog_entry.update': [
						{
							target: { id: idOf('leave_catalog_entry', npl.id), revision: npl.revision },
							set: { catalog_code: 'MEDICAL_LEAVE' }
						}
					]
				});
				yield* t.run_due();

				yield* createRosterWindow(t, '2026-04-21', '2026-05-20', [
					'2026-04-22',
					'2026-04-23',
					'2026-04-24'
				]);
				yield* pay(t, '2026-05');
				const may = yield* slip(t, '2026-05');

				assert.equal(checkpointOf(may.breakdown, 'PRORATED'), 3000);
				assert.equal(checkpointOf(may.breakdown, 'PAID_BASIC'), 3000);
				const nplRefund = may.breakdown.lines
					.filter((l) => l.period === '2026-04' && l.code === 'NPL' && l.party === 'EMPLOYEE')
					.reduce((s, l) => s + (l.direction === 'ADD' ? l.amount : -l.amount), 0);
				assert.equal(Math.round(nplRefund * 100), 30000);
				yield* assertOracleClean(t, '2026-05-31');
			}).pipe(Effect.provide(workspace({ seed: baseSeed(), now: '2026-05-25T02:00:00.000Z' })))
	);

	it.live(
		'A9: office worker (no roster) -> single roster_entry on 15 Apr with no clock-in -> inspect behaviour!',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				yield* syncAll(t);

				yield* pay(t, '2026-04');
				assert.equal(checkpointOf((yield* slip(t, '2026-04')).breakdown, 'PRORATED'), 3000);

				const admin = yield* t.as(t.admin);
				yield* admin.act({
					'roster_entry.create': [
						{
							employment_id: EMPLOYMENT,
							work_date: PlainDate.make('2026-04-15'),
							shift_definition_id: idOf('shift_definition', WORK),
							actual_worked_intervals: []
						}
					]
				});
				yield* t.run_due();

				yield* pay(t, '2026-05');
				const may = yield* slip(t, '2026-05');
				const aprProrated = may.breakdown.lines
					.filter(
						(l) => l.period === '2026-04' && l.party === 'EMPLOYEE' && l.subtotal === 'PRORATED'
					)
					.reduce((s, l) => s + (l.direction === 'ADD' ? l.amount : -l.amount), 0);
				// Section 0 design: presence of ANY roster row declares roster as source of truth for the cycle,
				// so a single roster row without the rest of the month marks every other unrostered weekday ABS.
				assert.ok(
					aprProrated < -1000,
					`Expected full unrostered-cycle ABS deduction, got ${aprProrated}`
				);
			}).pipe(Effect.provide(workspace({ seed: baseSeed(), now: '2026-05-25T02:00:00.000Z' })))
	);

	it.live(
		'A10: full-month ABS split across cutoffs (1-20 Apr ABS in Apr, 21-30 Apr ABS in May)',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				yield* syncAll(t);

				const aprWeekdays = weekdays('2026-04');
				yield* createRosterWindow(
					t,
					'2026-03-21',
					'2026-04-20',
					aprWeekdays.filter((d) => d <= '2026-04-20')
				);
				yield* pay(t, '2026-04');
				const apr = yield* slip(t, '2026-04');

				yield* createRosterWindow(
					t,
					'2026-04-21',
					'2026-05-20',
					aprWeekdays.filter((d) => d >= '2026-04-21')
				);
				yield* pay(t, '2026-05');
				const may = yield* slip(t, '2026-05');
				// 14 weekdays ABS in Apr (-1400) + 8 weekdays ABS in May (-800); weekends remain paid under partial ABS
				assert.equal(checkpointOf(apr.breakdown, 'PRORATED'), 1600);
				assert.equal(checkpointOf(may.breakdown, 'PRORATED'), 2200);
				assert.equal(may.breakdown.lines.filter((l) => l.period === '2026-04').length, 0);
				yield* assertOracleClean(t, '2026-05-31');
			}).pipe(Effect.provide(workspace({ seed: baseSeed(), now: '2026-05-25T02:00:00.000Z' })))
	);

	// one seed through the engine, the breadth of conversions in `payroll_properties.test.ts`; replay with HR_SEED=<n>
	for (const seedNum of process.env['HR_SEED'] === undefined
		? [701]
		: [Number(process.env['HR_SEED'])]) {
		it.live(
			`A11 PRNG chaos seed ${seedNum}: random ABS, late punch fixes, pre-approved/walk-in MC & NPL, ABS<->MC<->NPL conversions conserve net vs oracle`,
			() =>
				Effect.gen(function* () {
					const rng = mulberry32(seedNum);
					const windows: readonly [string, string, string][] = [
						['2026-03', '2026-02-21', '2026-03-20'],
						['2026-04', '2026-03-21', '2026-04-20'],
						['2026-05', '2026-04-21', '2026-05-20'],
						['2026-06', '2026-05-21', '2026-06-20']
					];
					const allWeekdays = ['2026-03', '2026-04', '2026-05'].flatMap((m) => weekdays(m));
					const finalState = new Map<string, 'WORK' | 'ABS' | 'MC' | 'NPL'>();
					const initialState = new Map<string, 'WORK' | 'ABS' | 'MC' | 'NPL'>();
					const preApproved = new Set<string>();
					for (const d of allWeekdays) {
						const r = rng();
						const init = r < 0.72 ? 'WORK' : r < 0.84 ? 'ABS' : r < 0.92 ? 'MC' : 'NPL';
						initialState.set(d, init);
						if ((init === 'MC' || init === 'NPL') && Number(d.slice(8, 10)) >= 21 && rng() < 0.6) {
							preApproved.add(d);
						}
						if (rng() < 0.25) {
							const r2 = rng();
							finalState.set(d, r2 < 0.4 ? 'WORK' : r2 < 0.65 ? 'ABS' : r2 < 0.85 ? 'MC' : 'NPL');
						} else {
							finalState.set(d, init);
						}
					}

					const runChaotic = Effect.gen(function* () {
						const t = yield* TestWorkspace;
						yield* syncAll(t);
						const admin = yield* t.as(t.admin);
						const leaveIdByDate = new Map<string, string>();
						const currentLeaveCode = new Map<string, 'MEDICAL_LEAVE' | 'NPL'>();

						const createManyLeaves = (
							items: readonly { readonly code: 'MEDICAL_LEAVE' | 'NPL'; readonly date: string }[]
						) =>
							Effect.gen(function* () {
								if (items.length === 0) return;
								yield* admin.act({
									'leave_catalog_entry.create': items.map((item) =>
										leaveCreate({
											entity_id: ENTITY,
											employment_id: EMPLOYMENT,
											catalog_code: item.code,
											days: wholeDays(item.date)
										})
									)
								});
								yield* t.run_due();
								const rows = yield* listLeaves(t);
								for (const item of items) {
									const hit = rows.find((r) =>
										r.leave_catalog_entry_day.some((d) => d.incurred_on === item.date)
									);
									if (hit) {
										leaveIdByDate.set(item.date, hit.id);
										currentLeaveCode.set(item.date, item.code);
									}
								}
							});

						let totalNet = 0;
						for (const [period, from, to] of windows) {
							const toCreate: { code: 'MEDICAL_LEAVE' | 'NPL'; date: string }[] = [];
							const tailDays = weekdays(period).filter((d) => Number(d.slice(8, 10)) >= 21);
							for (const d of tailDays) {
								if (preApproved.has(d)) {
									const st = initialState.get(d);
									if (st === 'MC' || st === 'NPL')
										toCreate.push({ code: st === 'MC' ? 'MEDICAL_LEAVE' : 'NPL', date: d });
								}
							}
							const windowDays: string[] = [];
							const absHere: string[] = [];
							for (
								let cur = new Date(`${from}T00:00:00Z`);
								cur <= new Date(`${to}T00:00:00Z`);
								cur.setUTCDate(cur.getUTCDate() + 1)
							) {
								const iso = cur.toISOString().slice(0, 10);
								if (weekend(iso)) continue;
								windowDays.push(iso);
								const st = initialState.get(iso) ?? 'WORK';
								if (st !== 'WORK') absHere.push(iso);
								if (
									(st === 'MC' || st === 'NPL') &&
									!leaveIdByDate.has(iso) &&
									!toCreate.some((x) => x.date === iso)
								) {
									toCreate.push({ code: st === 'MC' ? 'MEDICAL_LEAVE' : 'NPL', date: iso });
								}
							}
							yield* createManyLeaves(toCreate);
							yield* createRosterWindow(t, from, to, absHere);
							yield* pay(t, period);
							totalNet += (yield* slip(t, period)).net;

							const changedDays = windowDays.filter(
								(d) => (initialState.get(d) ?? 'WORK') !== (finalState.get(d) ?? 'WORK')
							);
							if (changedDays.length > 0) {
								const rosters = (yield* storedQuery(t, {
									roster_entry: {
										where: {
											employment_id: { eq: EMPLOYMENT },
											work_date: { in: changedDays.map(PlainDate.unsafe) }
										},
										fields: ['id', 'revision', 'work_date'],
										limit: 100
									}
								})).roster_entry.rows;
								const rosterUpdates = rosters.map((row) => ({
									target: { id: idOf('roster_entry', row.id), revision: row.revision },
									set: {
										actual_worked_intervals:
											(finalState.get(String(row.work_date)) ?? 'WORK') === 'WORK'
												? shiftSpan(String(row.work_date))
												: []
									}
								}));
								if (rosterUpdates.length > 0) {
									yield* admin.act({ 'roster_entry.update': rosterUpdates });
								}
								const leavesNow = yield* listLeaves(t);
								const byLeaveId = new Map(leavesNow.map((r) => [r.id, r] as const));
								const toDelete: {
									target: {
										id: ReturnType<typeof idOf<'leave_catalog_entry'>>;
										revision: number;
									};
								}[] = [];
								const toUpdate: {
									target: {
										id: ReturnType<typeof idOf<'leave_catalog_entry'>>;
										revision: number;
									};
									set: { catalog_code: string };
								}[] = [];
								const lateCreates: { code: 'MEDICAL_LEAVE' | 'NPL'; date: string }[] = [];
								for (const d of changedDays) {
									const after = finalState.get(d) ?? 'WORK';
									const existingId = leaveIdByDate.get(d);
									const wantCode =
										after === 'MC' ? 'MEDICAL_LEAVE' : after === 'NPL' ? 'NPL' : undefined;
									if (existingId && wantCode === undefined) {
										const leaveId = idOf('leave_catalog_entry', existingId);
										const curRow = must(byLeaveId.get(leaveId), 'leave');
										toDelete.push({
											target: {
												id: leaveId,
												revision: curRow.revision
											}
										});
										leaveIdByDate.delete(d);
										currentLeaveCode.delete(d);
									} else if (
										existingId &&
										wantCode !== undefined &&
										currentLeaveCode.get(d) !== wantCode
									) {
										const leaveId = idOf('leave_catalog_entry', existingId);
										const curRow = must(byLeaveId.get(leaveId), 'leave');
										toUpdate.push({
											target: {
												id: leaveId,
												revision: curRow.revision
											},
											set: { catalog_code: wantCode }
										});
										currentLeaveCode.set(d, wantCode);
									} else if (!existingId && wantCode !== undefined) {
										lateCreates.push({ code: wantCode, date: d });
									}
								}
								if (toDelete.length > 0)
									yield* admin.act({ 'leave_catalog_entry.delete': toDelete });
								if (toUpdate.length > 0)
									yield* admin.act({ 'leave_catalog_entry.update': toUpdate });
								yield* createManyLeaves(lateCreates);
								yield* t.run_due();
							}
						}
						yield* createRosterWindow(t, '2026-06-21', '2026-07-20');
						yield* pay(t, '2026-07');
						totalNet += (yield* slip(t, '2026-07')).net;
						yield* assertOracleClean(t, '2026-07-31');
						return Math.round(totalNet * 100) / 100;
					}).pipe(Effect.provide(workspace({ seed: baseSeed(), now: '2026-07-25T02:00:00.000Z' })));

					const runOracle = Effect.gen(function* () {
						const t = yield* TestWorkspace;
						yield* syncAll(t);
						const admin = yield* t.as(t.admin);
						let totalNet = 0;
						const filed = new Set<string>();
						for (const [period, from, to] of [
							...windows,
							['2026-07', '2026-06-21', '2026-07-20'] as const
						]) {
							const batchLeaves: { code: 'MEDICAL_LEAVE' | 'NPL'; date: string }[] = [];
							const tailDays = weekdays(period).filter((d) => Number(d.slice(8, 10)) >= 21);
							for (const d of tailDays) {
								if (preApproved.has(d)) {
									const st = finalState.get(d);
									if ((st === 'MC' || st === 'NPL') && !filed.has(d)) {
										batchLeaves.push({ code: st === 'MC' ? 'MEDICAL_LEAVE' : 'NPL', date: d });
										filed.add(d);
									}
								}
							}
							const absHere: string[] = [];
							for (
								let cur = new Date(`${from}T00:00:00Z`);
								cur <= new Date(`${to}T00:00:00Z`);
								cur.setUTCDate(cur.getUTCDate() + 1)
							) {
								const iso = cur.toISOString().slice(0, 10);
								if (weekend(iso)) continue;
								const st = finalState.get(iso) ?? 'WORK';
								if (st !== 'WORK') absHere.push(iso);
								if ((st === 'MC' || st === 'NPL') && !filed.has(iso)) {
									batchLeaves.push({ code: st === 'MC' ? 'MEDICAL_LEAVE' : 'NPL', date: iso });
									filed.add(iso);
								}
							}
							if (batchLeaves.length > 0) {
								yield* admin.act({
									'leave_catalog_entry.create': batchLeaves.map((item) =>
										leaveCreate({
											entity_id: ENTITY,
											employment_id: EMPLOYMENT,
											catalog_code: item.code,
											days: wholeDays(item.date)
										})
									)
								});
								yield* t.run_due();
							}
							yield* createRosterWindow(t, from, to, absHere);
							yield* pay(t, period);
							totalNet += (yield* slip(t, period)).net;
						}
						return Math.round(totalNet * 100) / 100;
					}).pipe(Effect.provide(workspace({ seed: baseSeed(), now: '2026-07-25T02:00:00.000Z' })));

					const chaotic = yield* runChaotic;
					const oracle = yield* runOracle;
					assert.ok(
						Math.abs(chaotic - oracle) <= 5,
						`Seed ${seedNum} net drift > RM5: chaotic=${chaotic}, oracle=${oracle}`
					);
				})
		);
	}
});
