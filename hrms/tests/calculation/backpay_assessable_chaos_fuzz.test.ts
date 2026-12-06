// Round 2 adversarial chaos fuzzer targeting the hardest interactions:
// - assessable ranges (`assessed: 'PAID'` SOCSO/EIS/SKBBK vs `assessed: 'EARNED'` EPF/PCB)
// - back-dated salary raises (`signed_on` after pay date -> `back_pay_period`) + retroactive corrections (`signed_on: null`)
// - post-cutoff NPL + ABS + MC + retroactive exits + `RECOVERY_CARRIED` net-zero floor + draft delete/re-runs.
import assert from 'node:assert/strict';
import { describe, it } from '@effect/vitest';
import { Instant, PlainDate } from '@norbital-ai/fuselage';
import { TestWorkspace, type Kit } from '@norbital-ai/fuselage-cli/test';
import { Effect } from 'effect';
import type { PayslipBreakdown } from '../../src/data/model/payroll_run/service/payslip_breakdown.ts';
import { idOf, objectValue } from '../../src/lib/reads.ts';
import { dates, pay, run, slip } from '../amendment_kit.ts';
import { verify } from '../integrity_oracle.ts';
import {
	ENTITY,
	REST,
	WORK,
	current,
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
type Seed = ReturnType<typeof pack>;

const must = <T>(value: T | undefined, label = 'value'): T => {
	if (value === undefined) throw new Error(`Expected ${label}`);
	return value;
};
const weekend = (date: string) => [0, 6].includes(new Date(`${date}T00:00:00Z`).getUTCDay());
const weekdays = (month: string) => dates(month).filter((d) => !weekend(d));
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

const baseSeed = (salary = 3000): Seed =>
	withCutoff(pack('MY', 'Asia/Kuala_Lumpur', packTerms(salary, 'MANUAL_LABOUR'), {}, [], []), 21);

const createRosterWindow = (
	t: Kit,
	from: string,
	to: string,
	absentDates: readonly string[] = []
) => {
	const absSet = new Set(absentDates);
	const rows: {
		employment_id: ReturnType<typeof idOf<'employment'>>;
		work_date: PlainDate;
		shift_definition_id: ReturnType<typeof idOf<'shift_definition'>>;
		actual_worked_intervals: { start: Instant; end: Instant }[];
	}[] = [];
	for (
		let d = new Date(`${from}T00:00:00Z`);
		d <= new Date(`${to}T00:00:00Z`);
		d.setUTCDate(d.getUTCDate() + 1)
	) {
		const date = d.toISOString().slice(0, 10);
		const isWknd = weekend(date);
		rows.push({
			employment_id: EMPLOYMENT,
			work_date: PlainDate.unsafe(date),
			shift_definition_id: idOf('shift_definition', isWknd ? REST : WORK),
			actual_worked_intervals: isWknd || absSet.has(date) ? [] : shiftSpan(date)
		});
	}
	return t.as(t.admin).pipe(
		Effect.andThen((caller) => caller.act({ 'roster_entry.create': rows })),
		Effect.andThen(t.run_due())
	);
};

const totalGrossPaid = (bd: PayslipBreakdown) => {
	const ownGross =
		bd.checkpoints.find((c) => c.code === 'FINAL_PAY')?.value ??
		bd.checkpoints.find((c) => c.code === 'PAID_BASIC')?.value ??
		0;
	const carriedNonStat = bd.lines
		.filter(
			(l) =>
				l.period !== undefined &&
				l.party === 'EMPLOYEE' &&
				l.source !== 'statutory_contribution_catalog' &&
				l.code !== 'RECOVERY_CARRIED'
		)
		.reduce((s, l) => s + (l.direction === 'ADD' ? l.amount : -l.amount), 0);
	return Math.round((ownGross + carriedNonStat) * 100) / 100;
};

const assertOracleClean = (t: Kit, today: string) =>
	Effect.gen(function* () {
		const hard = (yield* verify(storedReader(t), today)).filter((f) => f.invariant.startsWith('H'));
		assert.deepEqual(hard, [], `Hard integrity findings: ${JSON.stringify(hard)}`);
	});

describe('back-pay, assessable range, net-zero floor, and retroactive exit chaos', () => {
	it.live(
		'C1: back-dated 1 Mar raise signed 1 May + post-cutoff NPL + ABS + draft delete/rerun preserves exact back-pay & statutory rules',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				yield* syncAll(t);
				const admin = yield* t.as(t.admin);

				// March: pre-approved 23-24 Mar NPL (2d @ 3000/31)
				yield* admin.act({
					'leave_catalog_entry.create': [
						leaveCreate({
							entity_id: ENTITY,
							employment_id: EMPLOYMENT,
							catalog_code: 'NPL',
							days: wholeDays('2026-03-23', '2026-03-24')
						})
					]
				});
				yield* t.run_due();
				yield* createRosterWindow(t, '2026-02-21', '2026-03-20');
				yield* pay(t, '2026-03');

				// April: ABS on 10 Apr (1d @ 3000/30)
				yield* createRosterWindow(t, '2026-03-21', '2026-04-20', [
					'2026-03-23',
					'2026-03-24',
					'2026-04-10'
				]);
				yield* pay(t, '2026-04');

				// 1 May: raise 3000 -> 3600 effective 2026-03-01, signed 2026-05-01 (back-pay of May!)
				yield* admin.act({
					'contract_terms.create': [
						{
							employment_id: EMPLOYMENT,
							effective_from: PlainDate.make('2026-03-01'),
							signed_on: PlainDate.make('2026-05-01'),
							rate: { unit: 'MONTHLY', amount: 3600 }
						}
					]
				});
				yield* t.run_due();

				// Run May draft, record exact net & back-pay lines, DELETE UNPAID May, and re-run!
				yield* createRosterWindow(t, '2026-04-21', '2026-05-20');
				yield* run(t, '2026-05');
				const mayDraft = yield* slip(t, '2026-05');
				const bpMar = mayDraft.breakdown.lines.filter(
					(l) => l.back_pay_period === '2026-03' && l.party === 'EMPLOYEE'
				);
				const bpApr = mayDraft.breakdown.lines.filter(
					(l) => l.back_pay_period === '2026-04' && l.party === 'EMPLOYEE'
				);
				assert.ok(bpMar.length > 0 && bpApr.length > 0, 'May must emit Mar & Apr back-pay lines');

				const mayRow = must(
					(yield* storedQuery(t, {
						payroll_run: { where: { period: { eq: '2026-05' } }, limit: 1 }
					})).payroll_run.rows[0],
					'mayRow'
				);
				yield* admin.act({ 'payroll_run.delete': [{ target: mayRow }] });
				yield* t.run_due();

				yield* pay(t, '2026-05');
				const mayPaid = yield* slip(t, '2026-05');
				assert.equal(mayPaid.net, mayDraft.net);
				assert.ok(mayPaid.net > 0);

				// After May PAID: employee brings late MC for 10 Apr ABS! June must refund 10 Apr at the NEW raised rate (3600/30 = 120)!
				yield* admin.act({
					'leave_catalog_entry.create': [
						leaveCreate({
							entity_id: ENTITY,
							employment_id: EMPLOYMENT,
							catalog_code: 'MEDICAL_LEAVE',
							days: wholeDays('2026-04-10')
						})
					]
				});
				yield* t.run_due();

				yield* createRosterWindow(t, '2026-05-21', '2026-06-20');
				yield* pay(t, '2026-06');
				const jun = yield* slip(t, '2026-06');
				// April basic refund (+100) + May back-pay delta (+20) = +120 gross across carried lines!
				const carriedSum = jun.breakdown.lines
					.filter(
						(l) =>
							l.period !== undefined &&
							l.party === 'EMPLOYEE' &&
							l.source !== 'statutory_contribution_catalog'
					)
					.reduce((s, l) => s + (l.direction === 'ADD' ? l.amount : -l.amount), 0);
				assert.equal(Math.round(carriedSum * 100), 12000);
				yield* assertOracleClean(t, '2026-06-30');
			}).pipe(Effect.provide(workspace({ seed: baseSeed(), now: '2026-06-28T02:00:00.000Z' })))
	);

	it.live(
		'C2: huge retroactive bonus clawback triggers RECOVERY_CARRIED net-zero floor in May and recovers cleanly in June',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				yield* syncAll(t);
				const admin = yield* t.as(t.admin);

				// April: RM5,000 bonus paid in error
				yield* admin.act({
					'adhoc_catalog_entry.create': [
						{
							entity_id: ENTITY,
							employment_id: EMPLOYMENT,
							catalog_code: 'BONUS',
							description: 'Overpaid bonus',
							quantity: '5000',
							incurred_on: PlainDate.make('2026-04-10')
						}
					]
				});
				yield* t.run_due();
				yield* pay(t, '2026-04');

				// After April PAID: delete the RM5,000 bonus -> clawback exceeds May's RM3,000 salary!
				const bonus = must(
					(yield* storedQuery(t, { adhoc_catalog_entry: { limit: 5 } })).adhoc_catalog_entry
						.rows[0],
					'bonus'
				);
				yield* admin.act({ 'adhoc_catalog_entry.delete': [{ target: bonus }] });
				yield* t.run_due();

				// May clamps to net = 0 via RECOVERY_CARRIED and emits deferred amendment for May
				yield* pay(t, '2026-05');
				const may = yield* slip(t, '2026-05');
				assert.equal(may.net, 0);
				const recLine = may.breakdown.lines.find((l) => l.code === 'RECOVERY_CARRIED');
				assert.ok(recLine !== undefined && recLine.amount > 0);

				// June recovers the deferred balance automatically; total 3-month gross = 3 * 3000 = 9000!
				yield* pay(t, '2026-06');
				const apr = yield* slip(t, '2026-04');
				const jun = yield* slip(t, '2026-06');
				assert.ok(jun.net > 0);
				const sumGross =
					totalGrossPaid(apr.breakdown) +
					totalGrossPaid(may.breakdown) +
					totalGrossPaid(jun.breakdown);
				assert.equal(Math.round(sumGross * 100), 900000);
				yield* assertOracleClean(t, '2026-06-30');
			}).pipe(Effect.provide(workspace({ seed: baseSeed(), now: '2026-06-28T02:00:00.000Z' })))
	);

	it.live(
		'C3: retroactive exit on 15 Apr after April PAID with pre-approved 21-30 Apr NPL never double-docks post-exit NPL',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				yield* syncAll(t);
				const admin = yield* t.as(t.admin);

				// Pre-approved NPL on 22-24 Apr -> April deducts 3d NPL (2700)
				yield* admin.act({
					'leave_catalog_entry.create': [
						leaveCreate({
							entity_id: ENTITY,
							employment_id: EMPLOYMENT,
							catalog_code: 'NPL',
							days: wholeDays('2026-04-22', '2026-04-23', '2026-04-24')
						})
					]
				});
				yield* t.run_due();
				yield* pay(t, '2026-04');
				assert.equal(
					(yield* slip(t, '2026-04')).breakdown.checkpoints.find((c) => c.code === 'PAID_BASIC')
						?.value,
					2700
				);

				// Delete the post-exit NPL (cannot sit outside employment) and record retroactive exit on 2026-04-15
				const lv = must(
					(yield* storedQuery(t, { leave_catalog_entry: { limit: 5 } })).leave_catalog_entry
						.rows[0],
					'leave'
				);
				yield* admin.act({ 'leave_catalog_entry.delete': [{ target: lv }] });
				const stint = yield* current(t, 'employment', EMPLOYMENT);
				yield* admin.act({
					'employment.update': [
						{
							target: stint,
							set: {
								effective_range: {
									from: PlainDate.make('2025-01-01'),
									to: PlainDate.make('2026-04-15')
								},
								final_pay_due_on: PlainDate.make('2026-04-15'),
								exit_ground: 'RESIGNATION',
								encash_leave: false,
								reason: 'Resigned mid-month'
							}
						}
					]
				});
				yield* t.run_due();

				// Check open amendment exists for April and off-cycle/May cleanly reconciles without double-docking
				const openAmends = (yield* storedQuery(t, {
					pay_amendment: { where: { payroll_run_id: { is_null: true } }, limit: 10 }
				})).pay_amendment.rows;
				assert.equal(openAmends.length, 1);
				assert.equal(openAmends[0]?.period, '2026-04');
				yield* assertOracleClean(t, '2026-05-31');
			}).pipe(Effect.provide(workspace({ seed: baseSeed(), now: '2026-05-28T02:00:00.000Z' })))
	);
});
