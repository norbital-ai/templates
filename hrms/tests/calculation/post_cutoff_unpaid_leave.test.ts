// Adversarial torture & fuzz tests for zero-flag post-cutoff unpaid-leave sealing (owner, 2026-12-03):
// fresh-run sealing, delete/re-run UNPAID drafts, late NPL carried once as its own month's (owner, 2026-12-10),
// partial early-return deletions, delete/re-run UNPAID carrying run,
// NPL <-> AL catalog conversions, same-day AM/PM splits, retroactive salary raises & terminations,
// cross-tax-year & multi-month simultaneous edits, full-unpaid transitions, pending approvals,
// and seeded PRNG stateful conservation fuzzing.
import assert from 'node:assert/strict';
import { describe, it } from '@effect/vitest';
import { PlainDate } from '@norbital-ai/fuselage';
import { TestWorkspace, type Kit } from '@norbital-ai/fuselage-cli/test';
import { Effect, Schema } from 'effect';
import { PayslipBreakdown } from '../../src/data/model/payroll_run/service/payslip_breakdown.ts';
import { idOf, objectValue } from '../../src/lib/reads.ts';
import { carriedFor, dates, ownLines, pay, run, slip } from '../amendment_kit.ts';
import { verify } from '../integrity_oracle.ts';
import {
	ENTITY,
	leaveCreate,
	pack,
	packTerms,
	storedQuery,
	storedReader,
	syncAll,
	uuid,
	wholeDays,
	workspace,
	withLead
} from '../kit.ts';

const EMPLOYMENT = idOf('employment', uuid(6));
const SALARY = 3000;
type Seed = ReturnType<typeof pack>;

const must = <T>(value: T | undefined, label = 'value'): T => {
	if (value === undefined) throw new Error(`Expected ${label}`);
	return value;
};

const weekdays = (month: string, exclude: readonly string[] = []) =>
	dates(month).filter(
		(date) => ![0, 6].includes(new Date(`${date}T00:00:00Z`).getUTCDay()) && !exclude.includes(date)
	);

const withCutoff = (base: Seed, pay_cutoff_day: number): Seed => ({
	...base,
	pay_group: (base.pay_group ?? []).map((row) => ({
		...row,
		payment_schedule: { ...objectValue(row.payment_schedule), pay_cutoff_day }
	}))
});

const fileSlots = (
	t: Kit,
	catalog_code: string,
	days: readonly { date: string; part: 'AM' | 'PM' }[]
) =>
	t.as(t.admin).pipe(
		Effect.andThen((caller) =>
			caller.act({
				'leave_catalog_entry.create': [
					leaveCreate({
						entity_id: ENTITY,
						employment_id: EMPLOYMENT,
						catalog_code,
						days
					})
				]
			})
		),
		Effect.andThen(t.run_due())
	);

const fileLeave = (t: Kit, catalog_code: string, days: readonly string[]) =>
	fileSlots(t, catalog_code, wholeDays(...days));

const fileAdhoc = (t: Kit, code: string, incurred_on: string, quantity: number) =>
	t.as(t.admin).pipe(
		Effect.andThen((caller) =>
			caller.act({
				'adhoc_catalog_entry.create': [
					{
						entity_id: ENTITY,
						employment_id: EMPLOYMENT,
						catalog_code: code,
						incurred_on: PlainDate.unsafe(incurred_on),
						quantity: String(quantity),
						description: 'Test adhoc'
					}
				]
			})
		),
		Effect.andThen(t.run_due())
	);

const totalNplPaid = (t: Kit) =>
	Effect.gen(function* () {
		const slips = (yield* storedQuery(t, { payslip: { limit: 200 } })).payslip.rows;
		let total = 0;
		for (const s of slips) {
			const breakdown = Schema.decodeUnknownSync(PayslipBreakdown)(s.breakdown);
			for (const l of breakdown.lines) {
				if (l.code === 'NPL' && l.party === 'EMPLOYEE') {
					total += l.direction === 'DEDUCT' ? -l.amount : l.amount;
				}
			}
		}
		return Number(total.toFixed(2));
	});

const backPayFor = (t: Kit, period: string, target: string) =>
	slip(t, period).pipe(
		Effect.map((s) => {
			const totals: Record<string, number> = {};
			for (const line of s.breakdown.lines) {
				if (line.back_pay_period !== target) continue;
				const key = `${line.code}/${line.party}`;
				const signed = line.direction === 'DEDUCT' ? -line.amount : line.amount;
				totals[key] = Number(((totals[key] ?? 0) + signed).toFixed(2));
			}
			return totals;
		})
	);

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

const myDayCost = (salary: number, month: string): number => {
	const [y = 2026, m = 1] = month.split('-').map(Number);
	const daysInMonth = new Date(Date.UTC(y, m, 0)).getUTCDate();
	return Number((salary / daysInMonth).toFixed(2));
};

const deleteRun = (t: Kit, period: string) =>
	Effect.gen(function* () {
		const runs = (yield* storedQuery(t, {
			payroll_run: { where: { period: { eq: period } }, limit: 5 }
		})).payroll_run.rows;
		assert.equal(runs.length, 1);
		const target = must(runs[0], `run ${period}`);
		yield* (yield* t.as(t.admin)).act({
			'payroll_run.delete': [{ target: { id: target.id, revision: target.revision } }]
		});
		yield* t.run_due();
	});

const assertCleanOracle = (t: Kit, today: string) =>
	Effect.gen(function* () {
		const found = yield* verify(storedReader(t), today);
		const hard = found.filter((f) => f.invariant.startsWith('H'));
		assert.deepEqual(hard, []);
	});

const checkpoint = (breakdown: PayslipBreakdown, code: string) =>
	breakdown.checkpoints.find((row) => row.code === code)?.value ?? Number.NaN;

describe('zero-flag post-cutoff unpaid-leave sealing (adversarial torture & fuzz suite)', () => {
	it.live(
		'pre-approved 21–30 Apr NPL seals in April, survives delete/rerun of UNPAID drafts, and never double-deducts in May',
		() => {
			const seed = withCutoff(
				pack('ZH', 'Asia/Kuala_Lumpur', packTerms(SALARY, 'MANUAL_LABOUR'), {}, [], []),
				21
			);
			return Effect.gen(function* () {
				const t = yield* TestWorkspace;
				yield* fileLeave(t, 'NPL', ['2026-04-21', '2026-04-22', '2026-04-23', '2026-04-24']);
				yield* run(t, '2026-04');
				assert.equal((yield* ownLines(t, '2026-04'))['NPL/EMPLOYEE'], -400);

				yield* deleteRun(t, '2026-04');
				yield* fileLeave(t, 'NPL', ['2026-04-27', '2026-04-28', '2026-04-29', '2026-04-30']);
				const aprRun = yield* pay(t, '2026-04');
				assert.equal((yield* ownLines(t, '2026-04'))['NPL/EMPLOYEE'], -800);

				yield* run(t, '2026-05');
				assert.equal((yield* ownLines(t, '2026-05'))['NPL/EMPLOYEE'], undefined);
				yield* deleteRun(t, '2026-05');
				yield* pay(t, '2026-05');
				assert.equal((yield* ownLines(t, '2026-05'))['NPL/EMPLOYEE'], undefined);
				assert.deepEqual(yield* carriedFor(t, '2026-05', '2026-04'), {});

				const slots = (yield* storedQuery(t, { leave_catalog_entry_day: { limit: 50 } }))
					.leave_catalog_entry_day.rows;
				assert.equal(slots.length, 16);
				assert.ok(slots.every((r) => r.payroll_run_id === aprRun.id));
				yield* assertCleanOracle(t, '2026-05-25');
			}).pipe(Effect.provide(workspace({ seed, now: '2026-05-25T02:00:00.000Z' })));
		}
	);

	it.live(
		'late 24 Apr NPL keyed after April is PAID is carried once as April’s, even across delete/rerun of UNPAID May',
		() => {
			const seed = withCutoff(
				pack('ZH', 'Asia/Kuala_Lumpur', packTerms(SALARY, 'MANUAL_LABOUR'), {}, [], []),
				21
			);
			return Effect.gen(function* () {
				const t = yield* TestWorkspace;
				yield* pay(t, '2026-04');
				assert.equal((yield* ownLines(t, '2026-04'))['NPL/EMPLOYEE'], undefined);

				yield* fileLeave(t, 'NPL', ['2026-04-24']);
				yield* fileLeave(t, 'NPL', ['2026-04-10']);

				yield* run(t, '2026-05');
				assert.equal((yield* carriedFor(t, '2026-05', '2026-04'))['NPL/EMPLOYEE'], -200);
				assert.equal((yield* ownLines(t, '2026-05'))['NPL/EMPLOYEE'], undefined);

				yield* deleteRun(t, '2026-05');
				const mayRun = yield* pay(t, '2026-05');
				assert.equal((yield* carriedFor(t, '2026-05', '2026-04'))['NPL/EMPLOYEE'], -200);
				assert.equal((yield* ownLines(t, '2026-05'))['NPL/EMPLOYEE'], undefined);

				const slots = (yield* storedQuery(t, { leave_catalog_entry_day: { limit: 50 } }))
					.leave_catalog_entry_day.rows;
				assert.ok(slots.every((r) => r.payroll_run_id === mayRun.id));
				yield* assertCleanOracle(t, '2026-05-25');
			}).pipe(Effect.provide(workspace({ seed, now: '2026-05-25T02:00:00.000Z' })));
		}
	);

	it.live(
		'early return deletes 27–30 Apr after April PAID, survives deleting UNPAID May + deleting another day + full entry delete in June',
		() => {
			const seed = withCutoff(
				pack('ZH', 'Asia/Kuala_Lumpur', packTerms(SALARY, 'MANUAL_LABOUR'), {}, [], []),
				21
			);
			return Effect.gen(function* () {
				const t = yield* TestWorkspace;
				const admin = yield* t.as(t.admin);
				yield* fileLeave(t, 'NPL', [
					'2026-04-21',
					'2026-04-22',
					'2026-04-23',
					'2026-04-24',
					'2026-04-27',
					'2026-04-28',
					'2026-04-29',
					'2026-04-30'
				]);
				yield* pay(t, '2026-04');
				assert.equal((yield* ownLines(t, '2026-04'))['NPL/EMPLOYEE'], -800);

				const q1 = yield* storedQuery(t, {
					leave_catalog_entry: { limit: 5 },
					leave_catalog_entry_day: { limit: 50 }
				});
				const entry1 = must(q1.leave_catalog_entry.rows[0], 'entry1');
				const delLateApr = q1.leave_catalog_entry_day.rows.filter(
					(r) => r.incurred_on >= '2026-04-27'
				);
				yield* admin.act({
					'leave_catalog_entry.update': [
						{ target: entry1, set: { leave_catalog_entry_day: { delete: delLateApr } } }
					]
				});
				yield* t.run_due();

				yield* run(t, '2026-05');
				assert.equal((yield* carriedFor(t, '2026-05', '2026-04'))['NPL/EMPLOYEE'], 400);

				yield* deleteRun(t, '2026-05');
				const q2 = yield* storedQuery(t, {
					leave_catalog_entry: { limit: 5 },
					leave_catalog_entry_day: { limit: 50 }
				});
				const entry2 = must(q2.leave_catalog_entry.rows[0], 'entry2');
				const del24 = q2.leave_catalog_entry_day.rows.filter((r) => r.incurred_on === '2026-04-24');
				yield* admin.act({
					'leave_catalog_entry.update': [
						{ target: entry2, set: { leave_catalog_entry_day: { delete: del24 } } }
					]
				});
				yield* t.run_due();

				yield* pay(t, '2026-05');
				assert.equal((yield* carriedFor(t, '2026-05', '2026-04'))['NPL/EMPLOYEE'], 500);
				assert.equal((yield* ownLines(t, '2026-05'))['NPL/EMPLOYEE'], undefined);

				const q3 = yield* storedQuery(t, { leave_catalog_entry: { limit: 5 } });
				yield* admin.act({
					'leave_catalog_entry.delete': [{ target: must(q3.leave_catalog_entry.rows[0], 'entry3') }]
				});
				yield* t.run_due();

				yield* pay(t, '2026-06');
				assert.equal((yield* carriedFor(t, '2026-06', '2026-04'))['NPL/EMPLOYEE'], 300);
				assert.deepEqual(yield* carriedFor(t, '2026-06', '2026-05'), {});
				yield* assertCleanOracle(t, '2026-06-25');
			}).pipe(Effect.provide(workspace({ seed, now: '2026-06-25T02:00:00.000Z' })));
		}
	);

	it.live(
		'adding a new 27 Apr slot to an already-sealed 21–24 Apr NPL entry after April PAID carries 27 Apr in May as April’s',
		() => {
			const seed = withCutoff(
				pack('ZH', 'Asia/Kuala_Lumpur', packTerms(SALARY, 'MANUAL_LABOUR'), {}, [], []),
				21
			);
			return Effect.gen(function* () {
				const t = yield* TestWorkspace;
				const admin = yield* t.as(t.admin);
				yield* fileLeave(t, 'NPL', ['2026-04-21', '2026-04-22', '2026-04-23', '2026-04-24']);
				const aprRun = yield* pay(t, '2026-04');
				assert.equal((yield* ownLines(t, '2026-04'))['NPL/EMPLOYEE'], -400);

				const q = yield* storedQuery(t, { leave_catalog_entry: { limit: 5 } });
				yield* admin.act({
					'leave_catalog_entry.update': [
						{
							target: must(q.leave_catalog_entry.rows[0], 'entry'),
							set: {
								leave_catalog_entry_day: {
									create: [
										{ incurred_on: PlainDate.make('2026-04-27'), part: 'AM' },
										{ incurred_on: PlainDate.make('2026-04-27'), part: 'PM' }
									]
								}
							}
						}
					]
				});
				yield* t.run_due();

				const mayRun = yield* pay(t, '2026-05');
				assert.equal((yield* carriedFor(t, '2026-05', '2026-04'))['NPL/EMPLOYEE'], -100);
				assert.equal((yield* ownLines(t, '2026-05'))['NPL/EMPLOYEE'], undefined);

				const slots = (yield* storedQuery(t, { leave_catalog_entry_day: { limit: 50 } }))
					.leave_catalog_entry_day.rows;
				assert.ok(
					slots
						.filter((r) => r.incurred_on <= '2026-04-24')
						.every((r) => r.payroll_run_id === aprRun.id)
				);
				assert.ok(
					slots
						.filter((r) => r.incurred_on === '2026-04-27')
						.every((r) => r.payroll_run_id === mayRun.id)
				);
				yield* assertCleanOracle(t, '2026-05-25');
			}).pipe(Effect.provide(workspace({ seed, now: '2026-05-25T02:00:00.000Z' })));
		}
	);

	it.live(
		'converting a sealed post-cutoff 21–24 Apr NPL entry to paid ANNUAL_LEAVE after April PAID refunds April NPL and re-seals slots to May cleanly',
		() => {
			const seed = withCutoff(
				pack('ZH', 'Asia/Kuala_Lumpur', packTerms(SALARY, 'MANUAL_LABOUR'), {}, [], []),
				21
			);
			return Effect.gen(function* () {
				const t = yield* TestWorkspace;
				const admin = yield* t.as(t.admin);
				yield* syncAll(t);
				yield* fileLeave(t, 'NPL', ['2026-04-21', '2026-04-22', '2026-04-23', '2026-04-24']);
				yield* pay(t, '2026-04');
				assert.equal((yield* ownLines(t, '2026-04'))['NPL/EMPLOYEE'], -400);

				const q = yield* storedQuery(t, { leave_catalog_entry: { limit: 5 } });
				yield* admin.act({
					'leave_catalog_entry.update': [
						{
							target: must(q.leave_catalog_entry.rows[0], 'entry'),
							set: { catalog_code: 'ANNUAL_LEAVE' }
						}
					]
				});
				yield* t.run_due();

				const mayRun = yield* pay(t, '2026-05');
				assert.equal((yield* carriedFor(t, '2026-05', '2026-04'))['NPL/EMPLOYEE'], 400);
				assert.equal((yield* ownLines(t, '2026-05'))['NPL/EMPLOYEE'], undefined);
				const slots = (yield* storedQuery(t, { leave_catalog_entry_day: { limit: 50 } }))
					.leave_catalog_entry_day.rows;
				assert.ok(slots.every((r) => r.payroll_run_id === mayRun.id));
				yield* assertCleanOracle(t, '2026-05-25');
			}).pipe(Effect.provide(workspace({ seed, now: '2026-05-25T02:00:00.000Z' })));
		}
	);

	it.live(
		'multi-month single-entry long leave (09–30 Apr + full May + 02–19 Jun) seals cleanly across all 3 months with delete/rerun',
		() => {
			const MAY_HOLIDAYS = ['2026-05-01', '2026-05-27'];
			const seed = withCutoff(
				pack(
					'ZH',
					'Asia/Kuala_Lumpur',
					packTerms(SALARY, 'MANUAL_LABOUR'),
					{},
					[],
					MAY_HOLIDAYS.map((date) => ({ date, kind: 'PUBLIC_HOLIDAY' as const }))
				),
				21
			);
			const aprDays = weekdays('2026-04').filter((d) => d >= '2026-04-09');
			const mayDays = weekdays('2026-05', MAY_HOLIDAYS);
			const junDays = weekdays('2026-06').filter((d) => d >= '2026-06-02' && d <= '2026-06-19');
			return Effect.gen(function* () {
				const t = yield* TestWorkspace;
				yield* fileLeave(t, 'NPL', [...aprDays, ...mayDays, ...junDays]);

				const aprRun = yield* pay(t, '2026-04');
				assert.equal((yield* ownLines(t, '2026-04'))['NPL/EMPLOYEE'], -(aprDays.length * 100));

				const mayRun = yield* pay(t, '2026-05');
				const maySlip = yield* slip(t, '2026-05');
				assert.equal(
					checkpoint(maySlip.breakdown, 'PAID_BASIC'),
					Number((2 * Number((SALARY / 31).toFixed(2))).toFixed(2))
				);

				yield* run(t, '2026-06');
				yield* deleteRun(t, '2026-06');
				const junRun = yield* pay(t, '2026-06');
				assert.equal((yield* ownLines(t, '2026-06'))['NPL/EMPLOYEE'], -(junDays.length * 100));
				assert.deepEqual(yield* carriedFor(t, '2026-06', '2026-04'), {});
				assert.deepEqual(yield* carriedFor(t, '2026-06', '2026-05'), {});

				const slots = (yield* storedQuery(t, { leave_catalog_entry_day: { limit: 200 } }))
					.leave_catalog_entry_day.rows;
				assert.ok(
					slots
						.filter((r) => r.incurred_on.startsWith('2026-04'))
						.every((r) => r.payroll_run_id === aprRun.id)
				);
				assert.ok(
					slots
						.filter((r) => r.incurred_on.startsWith('2026-05'))
						.every((r) => r.payroll_run_id === mayRun.id)
				);
				assert.ok(
					slots
						.filter((r) => r.incurred_on.startsWith('2026-06'))
						.every((r) => r.payroll_run_id === junRun.id)
				);
				yield* assertCleanOracle(t, '2026-06-25');
			}).pipe(Effect.provide(workspace({ seed, now: '2026-06-25T02:00:00.000Z' })));
		}
	);

	it.live(
		'refuses editing or deleting post-cutoff NPL while April is still UNPAID draft, and handles delete+recreate after PAID with exact net zero in May',
		() => {
			const seed = withCutoff(
				pack('ZH', 'Asia/Kuala_Lumpur', packTerms(SALARY, 'MANUAL_LABOUR'), {}, [], []),
				21
			);
			return Effect.gen(function* () {
				const t = yield* TestWorkspace;
				const admin = yield* t.as(t.admin);
				yield* fileLeave(t, 'NPL', ['2026-04-21', '2026-04-22', '2026-04-23', '2026-04-24']);

				yield* run(t, '2026-04');
				const before = must(
					(yield* storedQuery(t, { leave_catalog_entry: { limit: 5 } })).leave_catalog_entry
						.rows[0],
					'before'
				);
				const refused = yield* admin
					.act({ 'leave_catalog_entry.delete': [{ target: before }] })
					.pipe(Effect.flip);
				assert.ok(String(refused).includes('not paid yet'));

				const draftRun = must(
					(yield* storedQuery(t, { payroll_run: { limit: 5 } })).payroll_run.rows[0],
					'draftRun'
				);
				yield* admin.act({ 'payroll_run.update': [{ target: draftRun, set: { state: 'PAID' } }] });
				yield* t.run_due();

				const afterPaid = must(
					(yield* storedQuery(t, { leave_catalog_entry: { limit: 5 } })).leave_catalog_entry
						.rows[0],
					'afterPaid'
				);
				yield* admin.act({ 'leave_catalog_entry.delete': [{ target: afterPaid }] });
				yield* t.run_due();
				yield* fileLeave(t, 'NPL', ['2026-04-21', '2026-04-22', '2026-04-23', '2026-04-24']);

				const mayRun = yield* pay(t, '2026-05');
				assert.equal((yield* carriedFor(t, '2026-05', '2026-04'))['NPL/EMPLOYEE'], undefined);
				assert.equal((yield* ownLines(t, '2026-05'))['NPL/EMPLOYEE'], undefined);
				const slots = (yield* storedQuery(t, { leave_catalog_entry_day: { limit: 50 } }))
					.leave_catalog_entry_day.rows;
				assert.ok(slots.every((r) => r.payroll_run_id === mayRun.id));
				yield* assertCleanOracle(t, '2026-05-25');
			}).pipe(Effect.provide(workspace({ seed, now: '2026-05-25T02:00:00.000Z' })));
		}
	);

	it.live(
		'converting pre-approved post-cutoff paid ANNUAL_LEAVE to NPL after April PAID is carried in May as April’s',
		() => {
			const seed = withCutoff(
				pack('ZH', 'Asia/Kuala_Lumpur', packTerms(SALARY, 'MANUAL_LABOUR'), {}, [], []),
				21
			);
			return Effect.gen(function* () {
				const t = yield* TestWorkspace;
				const admin = yield* t.as(t.admin);
				yield* syncAll(t);
				yield* fileLeave(t, 'ANNUAL_LEAVE', [
					'2026-04-21',
					'2026-04-22',
					'2026-04-23',
					'2026-04-24'
				]);

				yield* pay(t, '2026-04');
				assert.equal((yield* ownLines(t, '2026-04'))['NPL/EMPLOYEE'], undefined);
				const slotsAfterApr = (yield* storedQuery(t, { leave_catalog_entry_day: { limit: 50 } }))
					.leave_catalog_entry_day.rows;
				assert.ok(slotsAfterApr.every((r) => r.payroll_run_id === null));

				const q = yield* storedQuery(t, { leave_catalog_entry: { limit: 5 } });
				yield* admin.act({
					'leave_catalog_entry.update': [
						{ target: must(q.leave_catalog_entry.rows[0], 'entry'), set: { catalog_code: 'NPL' } }
					]
				});
				yield* t.run_due();

				const mayRun = yield* pay(t, '2026-05');
				assert.equal((yield* carriedFor(t, '2026-05', '2026-04'))['NPL/EMPLOYEE'], -400);
				assert.equal((yield* ownLines(t, '2026-05'))['NPL/EMPLOYEE'], undefined);
				const slotsAfterMay = (yield* storedQuery(t, { leave_catalog_entry_day: { limit: 50 } }))
					.leave_catalog_entry_day.rows;
				assert.ok(slotsAfterMay.every((r) => r.payroll_run_id === mayRun.id));
				yield* assertCleanOracle(t, '2026-05-25');
			}).pipe(Effect.provide(workspace({ seed, now: '2026-05-25T02:00:00.000Z' })));
		}
	);

	it.live(
		'retroactive salary raise (signed after Apr PAID) re-prices sealed 21–24 Apr NPL and a late 28 Apr NPL, both April’s',
		() => {
			const seed = withCutoff(
				pack('ZH', 'Asia/Kuala_Lumpur', packTerms(SALARY, 'MANUAL_LABOUR'), {}, [], []),
				21
			);
			return Effect.gen(function* () {
				const t = yield* TestWorkspace;
				const admin = yield* t.as(t.admin);
				yield* fileLeave(t, 'NPL', ['2026-04-21', '2026-04-22', '2026-04-23', '2026-04-24']);
				const aprRun = yield* pay(t, '2026-04');
				assert.equal((yield* ownLines(t, '2026-04'))['NPL/EMPLOYEE'], -400);

				yield* fileLeave(t, 'NPL', ['2026-04-28']);
				const group = must(
					(yield* storedQuery(t, { pay_group: { limit: 5 } })).pay_group.rows[0],
					'group'
				);
				yield* admin.act({
					'contract_terms.create': [
						{
							employment_id: EMPLOYMENT,
							effective_from: PlainDate.make('2026-04-01'),
							signed_on: PlainDate.make('2026-05-10'),
							pay_group_id: group.id,
							rate: { unit: 'MONTHLY', amount: 4500 }
						}
					]
				});
				yield* t.run_due();

				const mayRun = yield* pay(t, '2026-05');
				const bp = yield* backPayFor(t, '2026-05', '2026-04');
				assert.equal(bp['BASIC/EMPLOYEE'], 1500);
				// five days at the raise’s 50 a day, and the late day at the old 100
				assert.equal(bp['NPL/EMPLOYEE'], -250);
				assert.equal((yield* carriedFor(t, '2026-05', '2026-04'))['NPL/EMPLOYEE'], -100);
				assert.equal((yield* ownLines(t, '2026-05'))['NPL/EMPLOYEE'], undefined);

				const slots = (yield* storedQuery(t, { leave_catalog_entry_day: { limit: 50 } }))
					.leave_catalog_entry_day.rows;
				assert.ok(
					slots
						.filter((r) => r.incurred_on <= '2026-04-24')
						.every((r) => r.payroll_run_id === aprRun.id)
				);
				assert.ok(
					slots
						.filter((r) => r.incurred_on === '2026-04-28')
						.every((r) => r.payroll_run_id === mayRun.id)
				);
				yield* assertCleanOracle(t, '2026-05-25');
			}).pipe(Effect.provide(workspace({ seed, now: '2026-05-25T02:00:00.000Z' })));
		}
	);

	it.live(
		'retroactive termination on 2026-04-25 after April PAID sealed 21–30 Apr NPL does not double-dock post-exit days',
		() => {
			const seed = withCutoff(
				pack('ZH', 'Asia/Kuala_Lumpur', packTerms(SALARY, 'MANUAL_LABOUR'), {}, [], []),
				21
			);
			return Effect.gen(function* () {
				const t = yield* TestWorkspace;
				const admin = yield* t.as(t.admin);
				yield* fileLeave(t, 'NPL', [
					'2026-04-21',
					'2026-04-22',
					'2026-04-23',
					'2026-04-24',
					'2026-04-27',
					'2026-04-28',
					'2026-04-29',
					'2026-04-30'
				]);
				yield* pay(t, '2026-04');
				assert.equal((yield* ownLines(t, '2026-04'))['NPL/EMPLOYEE'], -800);

				const emp = must(
					(yield* storedQuery(t, { employment: { limit: 5 } })).employment.rows[0],
					'employment'
				);
				yield* admin.act({
					'employment.update': [
						{
							target: emp,
							set: {
								effective_range: {
									from: PlainDate.make('2025-01-01'),
									to: PlainDate.make('2026-04-25')
								},
								exit_ground: 'RESIGNATION'
							}
						}
					]
				});
				yield* t.run_due();

				const group = must(
					(yield* storedQuery(t, { pay_group: { limit: 5 } })).pay_group.rows[0],
					'group'
				);
				const amends = (yield* storedQuery(t, { pay_amendment: { limit: 10 } })).pay_amendment.rows;
				assert.ok(amends.length > 0);
				yield* admin.act({
					'payroll_run.create': [
						{
							entity_id: ENTITY,
							pay_group_id: group.id,
							period: '2026-05',
							kind: 'OFF_CYCLE',
							amendments: amends
						}
					]
				});
				yield* t.run_due();
				const offRun = must(
					(yield* storedQuery(t, {
						payroll_run: { where: { period: { eq: '2026-05' } }, limit: 5 }
					})).payroll_run.rows[0],
					'offRun'
				);
				yield* admin.act({ 'payroll_run.update': [{ target: offRun, set: { state: 'PAID' } }] });
				yield* t.run_due();

				const aprCarried = yield* carriedFor(t, '2026-05', '2026-04');
				assert.equal(aprCarried['PRORATED/EMPLOYEE'], -500);
				assert.equal(aprCarried['NPL/EMPLOYEE'], 400);
				yield* assertCleanOracle(t, '2026-05-25');
			}).pipe(Effect.provide(workspace({ seed, now: '2026-05-25T02:00:00.000Z' })));
		}
	);

	it.live(
		'same-day half-day split: 24 Apr AM sealed in Apr, 24 Apr PM added after Apr PAID, then 24 Apr AM deleted after May PAID (both halves are April’s)',
		() => {
			const seed = withCutoff(
				pack('ZH', 'Asia/Kuala_Lumpur', packTerms(SALARY, 'MANUAL_LABOUR'), {}, [], []),
				21
			);
			return Effect.gen(function* () {
				const t = yield* TestWorkspace;
				const admin = yield* t.as(t.admin);
				yield* fileSlots(t, 'NPL', [{ date: '2026-04-24', part: 'AM' }]);
				const aprRun = yield* pay(t, '2026-04');
				assert.equal((yield* ownLines(t, '2026-04'))['NPL/EMPLOYEE'], -50);

				const entry1 = must(
					(yield* storedQuery(t, { leave_catalog_entry: { limit: 5 } })).leave_catalog_entry
						.rows[0],
					'entry1'
				);
				yield* admin.act({
					'leave_catalog_entry.update': [
						{
							target: entry1,
							set: {
								leave_catalog_entry_day: {
									create: [{ incurred_on: PlainDate.make('2026-04-24'), part: 'PM' }]
								}
							}
						}
					]
				});
				yield* t.run_due();

				const mayRun = yield* pay(t, '2026-05');
				assert.equal((yield* carriedFor(t, '2026-05', '2026-04'))['NPL/EMPLOYEE'], -50);
				assert.equal((yield* ownLines(t, '2026-05'))['NPL/EMPLOYEE'], undefined);

				const entry2 = must(
					(yield* storedQuery(t, { leave_catalog_entry: { limit: 5 } })).leave_catalog_entry
						.rows[0],
					'entry2'
				);
				const amSlot = must(
					(yield* storedQuery(t, {
						leave_catalog_entry_day: { limit: 20 }
					})).leave_catalog_entry_day.rows.find((r) => r.part === 'AM'),
					'amSlot'
				);
				assert.equal(amSlot.payroll_run_id, aprRun.id);
				yield* admin.act({
					'leave_catalog_entry.update': [
						{ target: entry2, set: { leave_catalog_entry_day: { delete: [amSlot] } } }
					]
				});
				yield* t.run_due();

				yield* pay(t, '2026-06');
				assert.equal((yield* carriedFor(t, '2026-06', '2026-04'))['NPL/EMPLOYEE'], 50);
				assert.deepEqual(yield* carriedFor(t, '2026-06', '2026-05'), {});
				const remSlots = (yield* storedQuery(t, { leave_catalog_entry_day: { limit: 20 } }))
					.leave_catalog_entry_day.rows;
				assert.equal(remSlots.length, 1);
				const remaining = must(remSlots[0], 'remaining');
				assert.equal(remaining.part, 'PM');
				assert.equal(remaining.payroll_run_id, mayRun.id);
				yield* assertCleanOracle(t, '2026-06-25');
			}).pipe(Effect.provide(workspace({ seed, now: '2026-06-25T02:00:00.000Z' })));
		}
	);

	it.live(
		'cross-tax-year: 21–31 Dec 2025 sealed in Dec 2025 PAID, then 29–31 Dec deleted + late 24 Dec keyed in Jan 2026 stays December’s, through a later January correction',
		() => {
			const seed = withCutoff(
				pack('ZH', 'Asia/Kuala_Lumpur', packTerms(3100, 'MANUAL_LABOUR'), {}, [], []),
				21
			);
			return Effect.gen(function* () {
				const t = yield* TestWorkspace;
				const admin = yield* t.as(t.admin);
				yield* fileLeave(t, 'NPL', [
					'2025-12-22',
					'2025-12-23',
					'2025-12-29',
					'2025-12-30',
					'2025-12-31'
				]);
				const decRun = yield* pay(t, '2025-12');
				assert.equal((yield* ownLines(t, '2025-12'))['NPL/EMPLOYEE'], -500);

				const entry = must(
					(yield* storedQuery(t, { leave_catalog_entry: { limit: 5 } })).leave_catalog_entry
						.rows[0],
					'entry'
				);
				const toDel = (yield* storedQuery(t, {
					leave_catalog_entry_day: { limit: 50 }
				})).leave_catalog_entry_day.rows.filter((r) => r.incurred_on >= '2025-12-29');
				yield* admin.act({
					'leave_catalog_entry.update': [
						{ target: entry, set: { leave_catalog_entry_day: { delete: toDel } } }
					]
				});
				yield* t.run_due();
				yield* fileLeave(t, 'NPL', ['2025-12-24']);

				const janRun = yield* pay(t, '2026-01');
				assert.equal((yield* carriedFor(t, '2026-01', '2025-12'))['NPL/EMPLOYEE'], 200);
				assert.equal((yield* ownLines(t, '2026-01'))['NPL/EMPLOYEE'], undefined);

				const slots = (yield* storedQuery(t, { leave_catalog_entry_day: { limit: 50 } }))
					.leave_catalog_entry_day.rows;
				assert.ok(
					slots
						.filter((r) => r.incurred_on <= '2025-12-23')
						.every((r) => r.payroll_run_id === decRun.id)
				);
				assert.ok(
					slots
						.filter((r) => r.incurred_on === '2025-12-24')
						.every((r) => r.payroll_run_id === janRun.id)
				);
				yield* assertCleanOracle(t, '2026-01-25');

				// a January correction works January out again without taking December's carried day a second time
				yield* fileLeave(t, 'NPL', ['2026-01-08']);
				yield* pay(t, '2026-02');
				assert.equal((yield* carriedFor(t, '2026-02', '2026-01'))['NPL/EMPLOYEE'], -100);
				assert.deepEqual(yield* carriedFor(t, '2026-02', '2025-12'), {});
				yield* assertCleanOracle(t, '2026-02-25');
			}).pipe(Effect.provide(workspace({ seed, now: '2026-01-25T02:00:00.000Z' })));
		}
	);

	it.live(
		'two-month delayed NPL -> ANNUAL_LEAVE conversion (Apr PAID -> May PAID -> convert 21–24 Apr in June) refunds Apr & re-seals cleanly',
		() => {
			const seed = withCutoff(
				pack('ZH', 'Asia/Kuala_Lumpur', packTerms(SALARY, 'MANUAL_LABOUR'), {}, [], []),
				21
			);
			return Effect.gen(function* () {
				const t = yield* TestWorkspace;
				const admin = yield* t.as(t.admin);
				yield* syncAll(t);
				yield* fileLeave(t, 'NPL', ['2026-04-21', '2026-04-22', '2026-04-23', '2026-04-24']);
				yield* pay(t, '2026-04');
				yield* pay(t, '2026-05');

				const entry = must(
					(yield* storedQuery(t, { leave_catalog_entry: { limit: 5 } })).leave_catalog_entry
						.rows[0],
					'entry'
				);
				yield* admin.act({
					'leave_catalog_entry.update': [{ target: entry, set: { catalog_code: 'ANNUAL_LEAVE' } }]
				});
				yield* t.run_due();

				yield* run(t, '2026-06');
				yield* deleteRun(t, '2026-06');
				const junRun = yield* pay(t, '2026-06');
				assert.equal((yield* carriedFor(t, '2026-06', '2026-04'))['NPL/EMPLOYEE'], 400);
				assert.deepEqual(yield* carriedFor(t, '2026-06', '2026-05'), {});
				const slots = (yield* storedQuery(t, { leave_catalog_entry_day: { limit: 50 } }))
					.leave_catalog_entry_day.rows;
				assert.ok(slots.every((r) => r.payroll_run_id === junRun.id));
				yield* assertCleanOracle(t, '2026-06-25');
			}).pipe(Effect.provide(workspace({ seed, now: '2026-06-25T02:00:00.000Z' })));
		}
	);

	it.live(
		'multi-month single-entry split across Apr/May/Jun, then simultaneous deletions in ALL 3 paid months after Jun PAID + delete/rerun Jul',
		() => {
			const seed = withCutoff(
				pack('ZH', 'Asia/Kuala_Lumpur', packTerms(SALARY, 'MANUAL_LABOUR'), {}, [], []),
				21
			);
			return Effect.gen(function* () {
				const t = yield* TestWorkspace;
				const admin = yield* t.as(t.admin);
				yield* fileLeave(t, 'NPL', [
					'2026-04-21',
					'2026-04-22',
					'2026-04-23',
					'2026-04-24',
					'2026-05-21',
					'2026-05-22',
					'2026-06-22',
					'2026-06-23',
					'2026-06-24'
				]);
				yield* pay(t, '2026-04');
				yield* pay(t, '2026-05');
				yield* pay(t, '2026-06');

				const entry = must(
					(yield* storedQuery(t, { leave_catalog_entry: { limit: 5 } })).leave_catalog_entry
						.rows[0],
					'entry'
				);
				const toDel = (yield* storedQuery(t, {
					leave_catalog_entry_day: { limit: 50 }
				})).leave_catalog_entry_day.rows.filter((r) =>
					['2026-04-24', '2026-05-22', '2026-06-24'].includes(r.incurred_on)
				);
				yield* admin.act({
					'leave_catalog_entry.update': [
						{ target: entry, set: { leave_catalog_entry_day: { delete: toDel } } }
					]
				});
				yield* t.run_due();

				yield* run(t, '2026-07');
				yield* deleteRun(t, '2026-07');
				const entry2 = must(
					(yield* storedQuery(t, { leave_catalog_entry: { limit: 5 } })).leave_catalog_entry
						.rows[0],
					'entry2'
				);
				const toDel2 = (yield* storedQuery(t, {
					leave_catalog_entry_day: { limit: 50 }
				})).leave_catalog_entry_day.rows.filter((r) => r.incurred_on === '2026-04-23');
				yield* admin.act({
					'leave_catalog_entry.update': [
						{ target: entry2, set: { leave_catalog_entry_day: { delete: toDel2 } } }
					]
				});
				yield* t.run_due();

				yield* pay(t, '2026-07');
				assert.equal((yield* carriedFor(t, '2026-07', '2026-04'))['NPL/EMPLOYEE'], 200);
				assert.equal(
					(yield* carriedFor(t, '2026-07', '2026-05'))['NPL/EMPLOYEE'],
					myDayCost(SALARY, '2026-05')
				);
				assert.equal((yield* carriedFor(t, '2026-07', '2026-06'))['NPL/EMPLOYEE'], 100);
				yield* assertCleanOracle(t, '2026-07-25');
			}).pipe(Effect.provide(workspace({ seed, now: '2026-07-25T02:00:00.000Z' })));
		}
	);

	it.live(
		'partial -> full-unpaid transition after Apr PAID (pre-approved 21–30 Apr + late 01–20 Apr) zeros Apr basic cleanly with zero unsealed leaks',
		() => {
			const seed = withCutoff(
				pack('ZH', 'Asia/Kuala_Lumpur', packTerms(SALARY, 'MANUAL_LABOUR'), {}, [], []),
				21
			);
			return Effect.gen(function* () {
				const t = yield* TestWorkspace;
				const aprPost = weekdays('2026-04').filter((d) => d >= '2026-04-21');
				const aprPre = weekdays('2026-04').filter((d) => d <= '2026-04-20');
				yield* fileLeave(t, 'NPL', aprPost);
				yield* pay(t, '2026-04');
				assert.equal((yield* ownLines(t, '2026-04'))['NPL/EMPLOYEE'], -(aprPost.length * 100));

				yield* fileLeave(t, 'NPL', aprPre);
				yield* pay(t, '2026-05');
				assert.equal(
					(yield* carriedFor(t, '2026-05', '2026-04'))['NPL/EMPLOYEE'],
					-(SALARY - aprPost.length * 100)
				);
				assert.equal((yield* ownLines(t, '2026-05'))['NPL/EMPLOYEE'], undefined);
				const slots = (yield* storedQuery(t, { leave_catalog_entry_day: { limit: 100 } }))
					.leave_catalog_entry_day.rows;
				assert.ok(slots.every((r) => r.payroll_run_id != null));
				yield* assertCleanOracle(t, '2026-05-25');
			}).pipe(Effect.provide(workspace({ seed, now: '2026-05-25T02:00:00.000Z' })));
		}
	);

	it.live(
		'pending approval ($approval != null) post-cutoff NPL neither blocks nor deducts in April, and May carries it as April’s once approved after April PAID',
		() => {
			const base = withCutoff(
				pack('ZH', 'Asia/Kuala_Lumpur', packTerms(SALARY, 'MANUAL_LABOUR'), {}, [], []),
				21
			);
			// the employee team's manager
			const seed = withLead(base);
			return Effect.gen(function* () {
				const t = yield* TestWorkspace;
				const me = yield* t.as(
					t.member(['employee', 'requester'], { id: uuid(3), teams: ['employee'] })
				);
				const lead = yield* t.as(yield* t.sign_in('lead@example.test'));

				const asked = yield* me.act({
					'leave_catalog_entry.create': [
						leaveCreate({
							entity_id: ENTITY,
							employment_id: EMPLOYMENT,
							catalog_code: 'NPL',
							days: wholeDays('2026-04-21', '2026-04-22', '2026-04-23', '2026-04-24')
						})
					]
				});
				assert.equal(asked.kind, 'pending_approval');

				yield* pay(t, '2026-04');
				assert.equal((yield* ownLines(t, '2026-04'))['NPL/EMPLOYEE'], undefined);

				yield* lead.approvals.decide(asked.request_id, { decision: 'approve' });
				yield* t.run_due();

				const mayRun = yield* pay(t, '2026-05');
				assert.equal((yield* carriedFor(t, '2026-05', '2026-04'))['NPL/EMPLOYEE'], -400);
				assert.equal((yield* ownLines(t, '2026-05'))['NPL/EMPLOYEE'], undefined);
				const slots = (yield* storedQuery(t, { leave_catalog_entry_day: { limit: 50 } }))
					.leave_catalog_entry_day.rows;
				assert.ok(slots.every((r) => r.payroll_run_id === mayRun.id));
				yield* assertCleanOracle(t, '2026-05-25');
			}).pipe(Effect.provide(workspace({ seed, now: '2026-05-25T02:00:00.000Z' })));
		}
	);

	it.live(
		'full-unpaid -> partial transition after May PAID (late Apr carried by full-unpaid May, then May edited partial) refunds May alone in June',
		() => {
			const seed = withCutoff(
				pack('ZH', 'Asia/Kuala_Lumpur', packTerms(SALARY, 'MANUAL_LABOUR'), {}, [], []),
				21
			);
			return Effect.gen(function* () {
				const t = yield* TestWorkspace;
				const admin = yield* t.as(t.admin);
				yield* pay(t, '2026-04');
				yield* fileLeave(t, 'NPL', ['2026-04-21', '2026-04-22', '2026-04-23', '2026-04-24']);
				const mayAll = weekdays('2026-05');
				yield* fileLeave(t, 'NPL', mayAll);

				yield* pay(t, '2026-05');
				assert.equal((yield* ownLines(t, '2026-05'))['NPL/EMPLOYEE'], -SALARY);
				assert.equal((yield* carriedFor(t, '2026-05', '2026-04'))['NPL/EMPLOYEE'], -400);

				// both entries are sealed by May's run, so May's is named by the days it holds
				const toDel = (yield* storedQuery(t, {
					leave_catalog_entry_day: {
						where: {
							incurred_on: {
								gte: PlainDate.make('2026-05-04'),
								lte: PlainDate.make('2026-05-08')
							}
						},
						limit: 100
					}
				})).leave_catalog_entry_day.rows;
				const mayEntry = must(
					(yield* storedQuery(t, {
						leave_catalog_entry: { limit: 10 }
					})).leave_catalog_entry.rows.find((e) => e.id === toDel[0]?.leave_entry_id),
					'mayEntry'
				);
				yield* admin.act({
					'leave_catalog_entry.update': [
						{ target: mayEntry, set: { leave_catalog_entry_day: { delete: toDel } } }
					]
				});
				yield* t.run_due();

				yield* pay(t, '2026-06');
				const expectedMayNow = -(mayAll.length - 5) * myDayCost(SALARY, '2026-05');
				const expectedMayDiff = Number((expectedMayNow - -SALARY).toFixed(2));
				assert.equal((yield* carriedFor(t, '2026-06', '2026-05'))['NPL/EMPLOYEE'], expectedMayDiff);
				assert.equal((yield* ownLines(t, '2026-06'))['NPL/EMPLOYEE'], undefined);
				yield* assertCleanOracle(t, '2026-06-25');
			}).pipe(Effect.provide(workspace({ seed, now: '2026-06-25T02:00:00.000Z' })));
		}
	);

	it.live(
		'pre-approved 1–21 Apr sealed in Apr, then 22–24 Apr approved after Apr PAID is carried once in May as April’s',
		() => {
			const seed = withCutoff(
				pack('ZH', 'Asia/Kuala_Lumpur', packTerms(SALARY, 'MANUAL_LABOUR'), {}, [], []),
				21
			);
			const upto21 = weekdays('2026-04').filter((d) => d <= '2026-04-21');
			return Effect.gen(function* () {
				const t = yield* TestWorkspace;
				yield* fileLeave(t, 'NPL', upto21);
				const aprRun = yield* pay(t, '2026-04');
				assert.equal((yield* ownLines(t, '2026-04'))['NPL/EMPLOYEE'], -(upto21.length * 100));

				yield* fileLeave(t, 'NPL', ['2026-04-22', '2026-04-23', '2026-04-24']);
				const mayRun = yield* pay(t, '2026-05');
				assert.equal((yield* carriedFor(t, '2026-05', '2026-04'))['NPL/EMPLOYEE'], -300);
				assert.equal((yield* ownLines(t, '2026-05'))['NPL/EMPLOYEE'], undefined);

				const slots = (yield* storedQuery(t, { leave_catalog_entry_day: { limit: 100 } }))
					.leave_catalog_entry_day.rows;
				assert.ok(
					slots
						.filter((s) => s.incurred_on <= '2026-04-21')
						.every((s) => s.payroll_run_id === aprRun.id)
				);
				assert.ok(
					slots
						.filter((s) => s.incurred_on >= '2026-04-22')
						.every((s) => s.payroll_run_id === mayRun.id)
				);
				yield* assertCleanOracle(t, '2026-05-25');
			}).pipe(Effect.provide(workspace({ seed, now: '2026-05-25T02:00:00.000Z' })));
		}
	);

	it.live(
		'pre-approved 1–21 Apr sealed in Apr, then 22–30 Apr completes full month after Apr PAID -> May carries Apr full-unpaid & defers Mar -> May-only replay in Jun never double-deducts 22–30 Apr or drops deferred Mar',
		() => {
			const seed = withCutoff(
				pack('ZH', 'Asia/Kuala_Lumpur', packTerms(SALARY, 'MANUAL_LABOUR'), {}, [], []),
				21
			);
			const upto21 = weekdays('2026-04').filter((d) => d <= '2026-04-21');
			const restApr = weekdays('2026-04').filter((d) => d >= '2026-04-22');
			return Effect.gen(function* () {
				const t = yield* TestWorkspace;
				// March PAID, then late 23 & 31 Mar NPL: April carries it as March's
				yield* pay(t, '2026-03');
				yield* fileLeave(t, 'NPL', ['2026-03-23', '2026-03-31']);

				// April PAID with 1–21 Apr (not yet full-unpaid) + 23 & 31 Mar
				yield* fileLeave(t, 'NPL', upto21);
				yield* pay(t, '2026-04');

				// After Apr PAID: 22–30 Apr completes full-month April -> May carries full-unpaid Apr & defers 23 & 31 Mar to May own
				yield* fileLeave(t, 'NPL', restApr);
				yield* fileLeave(t, 'NPL', ['2026-05-14']);
				yield* pay(t, '2026-05');
				const marCost = Number((2 * myDayCost(SALARY, '2026-03')).toFixed(2));
				const mayDay = myDayCost(SALARY, '2026-05');
				assert.equal(yield* totalNplPaid(t), Number((-SALARY - marCost - mayDay).toFixed(2)));

				// After May PAID: late 19 May AM triggers May-only replay (April not directly amended!)
				yield* fileSlots(t, 'NPL', [{ date: '2026-05-19', part: 'AM' }]);
				yield* pay(t, '2026-06');
				const mayHalf = Math.round(0.5 * mayDay * 100) / 100;
				assert.equal((yield* carriedFor(t, '2026-06', '2026-05'))['NPL/EMPLOYEE'], -mayHalf);
				assert.deepEqual(yield* carriedFor(t, '2026-06', '2026-04'), {});
				assert.equal(
					yield* totalNplPaid(t),
					Number((-SALARY - marCost - mayDay - mayHalf).toFixed(2))
				);
				yield* assertCleanOracle(t, '2026-06-25');
			}).pipe(Effect.provide(workspace({ seed, now: '2026-06-25T02:00:00.000Z' })));
		}
	);

	it.live(
		'three-month split (1–21 Apr in Apr, 22–24 in May, 27–30 in Jun completing full month), then Jul early return (delete 27 Apr) + backdated 1 Apr raise conserves exact NPL',
		() => {
			const seed = withCutoff(
				pack('ZH', 'Asia/Kuala_Lumpur', packTerms(SALARY, 'MANUAL_LABOUR'), {}, [], []),
				21
			);
			const upto21 = weekdays('2026-04').filter((d) => d <= '2026-04-21');
			return Effect.gen(function* () {
				const t = yield* TestWorkspace;
				const admin = yield* t.as(t.admin);
				yield* fileLeave(t, 'NPL', upto21);
				yield* pay(t, '2026-04');

				yield* fileLeave(t, 'NPL', ['2026-04-22', '2026-04-23', '2026-04-24']);
				yield* pay(t, '2026-05');

				yield* fileLeave(t, 'NPL', ['2026-04-27', '2026-04-28', '2026-04-29', '2026-04-30']);
				yield* pay(t, '2026-06');
				assert.equal(yield* totalNplPaid(t), -SALARY);

				const entries = (yield* storedQuery(t, { leave_catalog_entry: { limit: 20 } }))
					.leave_catalog_entry.rows;
				const slot27 = (yield* storedQuery(t, {
					leave_catalog_entry_day: { limit: 100 }
				})).leave_catalog_entry_day.rows.filter((s) => s.incurred_on === '2026-04-27');
				const entry27 = must(
					entries.find((e) => e.id === slot27[0]?.leave_entry_id),
					'entry27'
				);
				yield* admin.act({
					'leave_catalog_entry.update': [
						{ target: entry27, set: { leave_catalog_entry_day: { delete: slot27 } } }
					]
				});
				yield* t.run_due();

				const group = must(
					(yield* storedQuery(t, { pay_group: { limit: 5 } })).pay_group.rows[0],
					'group'
				);
				yield* admin.act({
					'contract_terms.create': [
						{
							employment_id: EMPLOYMENT,
							effective_from: PlainDate.make('2026-04-01'),
							signed_on: PlainDate.make('2026-07-10'),
							pay_group_id: group.id,
							rate: { unit: 'MONTHLY', amount: 3600 }
						}
					]
				});
				yield* t.run_due();

				yield* pay(t, '2026-07');
				// 21 remaining Apr weekdays @ RM3,600/30 = RM120/day -> exact -RM2,520 across Apr..Jul
				assert.equal(yield* totalNplPaid(t), -2520);
				yield* assertCleanOracle(t, '2026-07-25');
			}).pipe(Effect.provide(workspace({ seed, now: '2026-07-25T02:00:00.000Z' })));
		}
	);

	it.live(
		'backdated 1 Apr raise after May carried full-unpaid Apr (22–30 Apr sealed to May) never double-prices 22–30 Apr in May back-pay',
		() => {
			const seed = withCutoff(
				pack('ZH', 'Asia/Kuala_Lumpur', packTerms(SALARY, 'MANUAL_LABOUR'), {}, [], []),
				21
			);
			const upto21 = weekdays('2026-04').filter((d) => d <= '2026-04-21');
			const restApr = weekdays('2026-04').filter((d) => d >= '2026-04-22');
			return Effect.gen(function* () {
				const t = yield* TestWorkspace;
				const admin = yield* t.as(t.admin);
				yield* fileLeave(t, 'NPL', upto21);
				yield* pay(t, '2026-04');
				yield* fileLeave(t, 'NPL', restApr);
				yield* pay(t, '2026-05');
				assert.equal(yield* totalNplPaid(t), -SALARY);

				const group = must(
					(yield* storedQuery(t, { pay_group: { limit: 5 } })).pay_group.rows[0],
					'group'
				);
				yield* admin.act({
					'contract_terms.create': [
						{
							employment_id: EMPLOYMENT,
							effective_from: PlainDate.make('2026-04-01'),
							signed_on: PlainDate.make('2026-06-10'),
							pay_group_id: group.id,
							rate: { unit: 'MONTHLY', amount: 3600 }
						}
					]
				});
				yield* t.run_due();

				yield* pay(t, '2026-06');
				assert.equal(yield* totalNplPaid(t), -3600);
				yield* assertCleanOracle(t, '2026-06-25');
			}).pipe(Effect.provide(workspace({ seed, now: '2026-06-25T02:00:00.000Z' })));
		}
	);

	it.live(
		'RECOVERY_CARRIED: retroactive full-month Apr NPL against full-unpaid May floors May net at 0 and recovers cleanly in Jun',
		() => {
			const seed = withCutoff(
				pack('ZH', 'Asia/Kuala_Lumpur', packTerms(SALARY, 'MANUAL_LABOUR'), {}, [], []),
				21
			);
			return Effect.gen(function* () {
				const t = yield* TestWorkspace;
				yield* pay(t, '2026-04');
				const aprSlip = yield* slip(t, '2026-04');

				yield* fileLeave(t, 'NPL', weekdays('2026-04'));
				yield* fileLeave(t, 'NPL', weekdays('2026-05'));
				yield* pay(t, '2026-05');
				const maySlip = yield* slip(t, '2026-05');
				assert.equal(maySlip.net, 0);
				assert.ok(maySlip.breakdown.lines.some((l) => l.code === 'RECOVERY_CARRIED'));

				yield* pay(t, '2026-06');
				const allSlips = (yield* storedQuery(t, { payslip: { limit: 20 } })).payslip.rows;
				assert.ok(allSlips.every((s) => Number(s.net_pay) >= 0));
				const sumNet = Number(allSlips.reduce((acc, s) => acc + Number(s.net_pay), 0).toFixed(2));
				assert.equal(sumNet, aprSlip.net);
				yield* assertCleanOracle(t, '2026-06-25');
			}).pipe(Effect.provide(workspace({ seed, now: '2026-06-25T02:00:00.000Z' })));
		}
	);

	it.live(
		'late 25–26 Mar NPL is carried once as March’s by a full-unpaid April, and not again in May or June',
		() => {
			const seed = withCutoff(
				pack('ZH', 'Asia/Kuala_Lumpur', packTerms(SALARY, 'MANUAL_LABOUR'), {}, [], []),
				21
			);
			return Effect.gen(function* () {
				const t = yield* TestWorkspace;
				yield* pay(t, '2026-03');
				yield* fileLeave(t, 'NPL', ['2026-03-25', '2026-03-26']);
				yield* fileLeave(t, 'NPL', weekdays('2026-04'));
				yield* fileLeave(t, 'NPL', weekdays('2026-05'));
				yield* pay(t, '2026-04');
				yield* pay(t, '2026-05');
				yield* pay(t, '2026-06');
				const marCost = Number((2 * myDayCost(SALARY, '2026-03')).toFixed(2));
				assert.equal((yield* carriedFor(t, '2026-04', '2026-03'))['NPL/EMPLOYEE'], -marCost);
				assert.equal(yield* totalNplPaid(t), -(SALARY * 2 + marCost));
				yield* assertCleanOracle(t, '2026-06-25');
			}).pipe(Effect.provide(workspace({ seed, now: '2026-06-25T02:00:00.000Z' })));
		}
	);

	it.live(
		'triple-bounce NPL -> ANNUAL_LEAVE -> NPL on post-cutoff 21–24 Apr across Apr/May/Jun preserves exact -400 total',
		() => {
			const seed = withCutoff(
				pack('ZH', 'Asia/Kuala_Lumpur', packTerms(SALARY, 'MANUAL_LABOUR'), {}, [], []),
				21
			);
			return Effect.gen(function* () {
				const t = yield* TestWorkspace;
				const admin = yield* t.as(t.admin);
				yield* syncAll(t);
				yield* fileLeave(t, 'NPL', ['2026-04-21', '2026-04-22', '2026-04-23', '2026-04-24']);
				yield* pay(t, '2026-04');
				assert.equal(yield* totalNplPaid(t), -400);

				const e1 = must(
					(yield* storedQuery(t, { leave_catalog_entry: { limit: 5 } })).leave_catalog_entry
						.rows[0],
					'e1'
				);
				yield* admin.act({
					'leave_catalog_entry.update': [{ target: e1, set: { catalog_code: 'ANNUAL_LEAVE' } }]
				});
				yield* t.run_due();
				yield* pay(t, '2026-05');
				assert.equal(yield* totalNplPaid(t), 0);

				const e2 = must(
					(yield* storedQuery(t, { leave_catalog_entry: { limit: 5 } })).leave_catalog_entry
						.rows[0],
					'e2'
				);
				yield* admin.act({
					'leave_catalog_entry.update': [{ target: e2, set: { catalog_code: 'NPL' } }]
				});
				yield* t.run_due();
				yield* pay(t, '2026-06');
				assert.equal(yield* totalNplPaid(t), -400);
				yield* assertCleanOracle(t, '2026-06-25');
			}).pipe(Effect.provide(workspace({ seed, now: '2026-06-25T02:00:00.000Z' })));
		}
	);

	it.live(
		'single entry 15 Apr–15 May (Apr seals 15–30 Apr): deleting 27–30 Apr AND adding 21–25 May before May PAID refunds Apr & seals May cleanly',
		() => {
			const seed = withCutoff(
				pack('ZH', 'Asia/Kuala_Lumpur', packTerms(SALARY, 'MANUAL_LABOUR'), {}, [], []),
				21
			);
			const initDays = [
				...weekdays('2026-04').filter((d) => d >= '2026-04-15'),
				...weekdays('2026-05').filter((d) => d <= '2026-05-15')
			];
			return Effect.gen(function* () {
				const t = yield* TestWorkspace;
				const admin = yield* t.as(t.admin);
				yield* fileLeave(t, 'NPL', initDays);
				yield* pay(t, '2026-04');

				const entry = must(
					(yield* storedQuery(t, { leave_catalog_entry: { limit: 5 } })).leave_catalog_entry
						.rows[0],
					'entry'
				);
				const delSlots = (yield* storedQuery(t, {
					leave_catalog_entry_day: { limit: 100 }
				})).leave_catalog_entry_day.rows.filter(
					(r) => r.incurred_on >= '2026-04-27' && r.incurred_on <= '2026-04-30'
				);
				yield* admin.act({
					'leave_catalog_entry.update': [
						{
							target: entry,
							set: {
								leave_catalog_entry_day: {
									delete: delSlots,
									create: [
										{ incurred_on: PlainDate.make('2026-05-21'), part: 'AM' },
										{ incurred_on: PlainDate.make('2026-05-21'), part: 'PM' },
										{ incurred_on: PlainDate.make('2026-05-22'), part: 'AM' },
										{ incurred_on: PlainDate.make('2026-05-22'), part: 'PM' },
										{ incurred_on: PlainDate.make('2026-05-25'), part: 'AM' },
										{ incurred_on: PlainDate.make('2026-05-25'), part: 'PM' }
									]
								}
							}
						}
					]
				});
				yield* t.run_due();

				yield* pay(t, '2026-05');
				assert.equal((yield* carriedFor(t, '2026-05', '2026-04'))['NPL/EMPLOYEE'], 400);
				const mayDays = initDays.filter((d) => d.startsWith('2026-05')).length + 3;
				assert.equal(
					(yield* ownLines(t, '2026-05'))['NPL/EMPLOYEE'],
					-Number((mayDays * myDayCost(SALARY, '2026-05')).toFixed(2))
				);

				yield* pay(t, '2026-06');
				assert.equal((yield* ownLines(t, '2026-06'))['NPL/EMPLOYEE'], undefined);
				assert.deepEqual(yield* carriedFor(t, '2026-06', '2026-04'), {});
				assert.deepEqual(yield* carriedFor(t, '2026-06', '2026-05'), {});
				yield* assertCleanOracle(t, '2026-06-25');
			}).pipe(Effect.provide(workspace({ seed, now: '2026-06-25T02:00:00.000Z' })));
		}
	);

	const chaosSeeds = process.env.HR_SEED !== undefined ? [Number(process.env.HR_SEED)] : [401, 402];
	for (const seedNum of chaosSeeds) {
		it.live(
			`carrier-replay chaos fuzz (${seedNum}): 5-month 1–21/22–30 full-month completions + bonuses + deletes + draft reruns conserve exact NPL`,
			() => {
				const MONTHS = ['2026-03', '2026-04', '2026-05', '2026-06', '2026-07'] as const;
				const seed = withCutoff(
					pack('ZH', 'Asia/Kuala_Lumpur', packTerms(SALARY, 'MANUAL_LABOUR'), {}, [], []),
					21
				);
				return Effect.gen(function* () {
					const rng = mulberry32(seedNum);
					const pick = <T>(arr: readonly T[]): T =>
						must(arr[Math.floor(rng() * arr.length)], 'pick');
					const t = yield* TestWorkspace;
					const admin = yield* t.as(t.admin);
					yield* syncAll(t);

					const usedDates = new Set<string>();
					const takeFreeDays = (pool: readonly string[], maxCount: number): string[] => {
						const avail = pool.filter((d) => !usedDates.has(d));
						if (avail.length === 0) return [];
						const n = Math.min(avail.length, 1 + Math.floor(rng() * maxCount));
						const chosen: string[] = [];
						for (let i = 0; i < n; i++) {
							const idx = Math.floor(rng() * avail.length);
							const d = must(avail.splice(idx, 1)[0], 'date');
							usedDates.add(d);
							chosen.push(d);
						}
						return chosen.sort();
					};

					for (let mi = 0; mi < MONTHS.length; mi++) {
						const month = must(MONTHS[mi], 'month');
						const allW = weekdays(month);
						const preW = allW.filter((d) => Number(d.slice(8)) <= 20);
						const postW = allW.filter((d) => Number(d.slice(8)) >= 21);

						if (mi === 1 && rng() < 0.6) {
							const upto21 = allW.filter((d) => Number(d.slice(8)) <= 21 && !usedDates.has(d));
							if (upto21.length > 0) {
								for (const d of upto21) usedDates.add(d);
								yield* fileLeave(t, 'NPL', upto21);
							}
						} else {
							if (rng() < 0.7) {
								const ds = takeFreeDays(preW, 3);
								if (ds.length > 0) {
									const slots = ds.flatMap((d) =>
										rng() < 0.35
											? [{ date: d, part: rng() < 0.5 ? ('AM' as const) : ('PM' as const) }]
											: wholeDays(d)
									);
									yield* fileSlots(t, 'NPL', slots);
								}
							}
							if (rng() < 0.85) {
								const ds = takeFreeDays(postW, 3);
								if (ds.length > 0) {
									const slots = ds.flatMap((d) =>
										rng() < 0.35
											? [{ date: d, part: rng() < 0.5 ? ('AM' as const) : ('PM' as const) }]
											: wholeDays(d)
									);
									const chosenCode = rng() < 0.8 ? 'NPL' : 'ANNUAL_LEAVE';
									if (chosenCode === 'NPL') {
										yield* fileSlots(t, 'NPL', slots);
									} else {
										const res = yield* fileSlots(t, 'ANNUAL_LEAVE', slots).pipe(Effect.result);
										if (res._tag === 'Failure') yield* fileSlots(t, 'NPL', slots);
									}
								}
							}
						}
						if (rng() < 0.5) {
							yield* run(t, month);
							yield* deleteRun(t, month);
							if (rng() < 0.5) {
								const ds = takeFreeDays(postW, 2);
								if (ds.length > 0) yield* fileLeave(t, 'NPL', ds);
							}
						}
						yield* pay(t, month);

						if (mi < MONTHS.length - 1) {
							if (mi === 1 && rng() < 0.6) {
								const rem = allW.filter((d) => !usedDates.has(d));
								if (rem.length > 0) {
									for (const d of rem) usedDates.add(d);
									yield* fileLeave(t, 'NPL', rem);
								}
							} else {
								if (rng() < 0.75) {
									const ds = takeFreeDays(postW, 2);
									if (ds.length > 0) yield* fileLeave(t, 'NPL', ds);
								}
								if (rng() < 0.5) {
									const ds = takeFreeDays(preW, 1);
									if (ds.length > 0) yield* fileLeave(t, 'NPL', ds);
								}
							}
							if (rng() < 0.5) {
								const targetM = pick(MONTHS.slice(0, mi + 1));
								yield* fileAdhoc(t, 'BONUS', `${targetM}-10`, 100 + Math.floor(rng() * 3) * 50);
							}
							for (let step = 0; step < 2; step++) {
								const allSlotsNow = (yield* storedQuery(t, {
									leave_catalog_entry_day: { limit: 500 }
								})).leave_catalog_entry_day.rows;
								const firstDateOf = new Map<string, string>();
								for (const s of allSlotsNow) {
									const key = String(s.leave_entry_id);
									const d = `${String(s.incurred_on)}:${String(s.part)}`;
									const cur = firstDateOf.get(key);
									if (cur === undefined || d < cur) firstDateOf.set(key, d);
								}
								const entries = [
									...(yield* storedQuery(t, { leave_catalog_entry: { limit: 100 } }))
										.leave_catalog_entry.rows
								].sort((a, b) =>
									`${firstDateOf.get(String(a.id)) ?? ''}:${String(a.catalog_code)}`.localeCompare(
										`${firstDateOf.get(String(b.id)) ?? ''}:${String(b.catalog_code)}`
									)
								);
								if (entries.length === 0 || rng() > 0.7) continue;
								const target = pick(entries);
								const slots = [
									...(yield* storedQuery(t, {
										leave_catalog_entry_day: {
											where: { leave_entry_id: { eq: target.id } },
											limit: 100
										}
									})).leave_catalog_entry_day.rows
								].sort((a, b) =>
									`${String(a.incurred_on)}:${String(a.part)}`.localeCompare(
										`${String(b.incurred_on)}:${String(b.part)}`
									)
								);
								const action = rng();
								if (action < 0.4 && slots.length > 1) {
									const delSlot = pick(slots);
									yield* admin.act({
										'leave_catalog_entry.update': [
											{ target, set: { leave_catalog_entry_day: { delete: [delSlot] } } }
										]
									});
									yield* t.run_due();
								} else if (action < 0.7) {
									const recreatedDates = slots.map((s) => ({
										date: String(s.incurred_on),
										part: s.part === 'AM' ? ('AM' as const) : ('PM' as const)
									}));
									const code = String(target.catalog_code);
									yield* admin.act({ 'leave_catalog_entry.delete': [{ target }] });
									yield* t.run_due();
									if (rng() < 0.4) yield* fileSlots(t, code, recreatedDates);
								} else {
									const nextCode = target.catalog_code === 'NPL' ? 'ANNUAL_LEAVE' : 'NPL';
									if (nextCode === 'NPL' || slots.length <= 4) {
										const res = yield* admin
											.act({
												'leave_catalog_entry.update': [{ target, set: { catalog_code: nextCode } }]
											})
											.pipe(Effect.result);
										if (res._tag === 'Success') yield* t.run_due();
									}
								}
							}
						}

						const curSlips = (yield* storedQuery(t, { payslip: { limit: 100 } })).payslip.rows;
						assert.ok(curSlips.every((s) => Number(s.net_pay) >= 0));
						yield* assertCleanOracle(t, `${month}-25`);
					}

					const runs = (yield* storedQuery(t, { payroll_run: { limit: 20 } })).payroll_run.rows;
					const paidRunIds = new Set(
						runs.filter((r) => r.state === 'PAID').map((r) => String(r.id))
					);
					const allEntries = (yield* storedQuery(t, { leave_catalog_entry: { limit: 200 } }))
						.leave_catalog_entry.rows;
					const codeByEntry = new Map(
						allEntries.map((e) => [String(e.id), String(e.catalog_code)])
					);
					const allSlots = (yield* storedQuery(t, { leave_catalog_entry_day: { limit: 500 } }))
						.leave_catalog_entry_day.rows;

					const nplByDate = new Map<string, Set<string>>();
					for (const slot of allSlots) {
						if (codeByEntry.get(String(slot.leave_entry_id)) !== 'NPL') continue;
						assert.ok(slot.payroll_run_id != null && paidRunIds.has(String(slot.payroll_run_id)));
						const set = nplByDate.get(String(slot.incurred_on)) ?? new Set<string>();
						set.add(String(slot.part));
						nplByDate.set(String(slot.incurred_on), set);
					}

					let expectedTotalNpl = 0;
					for (const m of MONTHS) {
						const mw = weekdays(m);
						const isFullUnpaid =
							mw.length > 0 &&
							mw.every((d) => {
								const s = nplByDate.get(d);
								return s?.has('AM') === true && s.has('PM') === true;
							});
						if (isFullUnpaid) expectedTotalNpl -= SALARY;
						else {
							let halfDays = 0;
							for (const d of dates(m)) halfDays += nplByDate.get(d)?.size ?? 0;
							expectedTotalNpl -= Number(((halfDays / 2) * myDayCost(SALARY, m)).toFixed(2));
						}
					}
					expectedTotalNpl = Number(expectedTotalNpl.toFixed(2));
					const actualTotalNpl = yield* totalNplPaid(t);
					assert.ok(
						Math.abs(actualTotalNpl - expectedTotalNpl) <= 0.1,
						`Seed ${seedNum}: actual=${actualTotalNpl} expected=${expectedTotalNpl}`
					);
				}).pipe(Effect.provide(workspace({ seed, now: '2026-07-25T02:00:00.000Z' })));
			}
		);
	}

	const fuzzSeeds =
		process.env.HR_SEED !== undefined ? [Number(process.env.HR_SEED)] : [101, 202, 303];
	for (const seedNum of fuzzSeeds) {
		it.live(
			`seeded PRNG fuzz (${seedNum}): 4-month chaotic post-cutoff edits/deletes/conversions/reruns preserve exact NPL conservation & 0 oracle findings`,
			() => {
				const MONTHS = ['2026-03', '2026-04', '2026-05', '2026-06'] as const;
				const seed = withCutoff(
					pack('ZH', 'Asia/Kuala_Lumpur', packTerms(SALARY, 'MANUAL_LABOUR'), {}, [], []),
					21
				);
				return Effect.gen(function* () {
					const rng = mulberry32(seedNum);
					const pick = <T>(arr: readonly T[]): T =>
						must(arr[Math.floor(rng() * arr.length)], 'pick');
					const t = yield* TestWorkspace;
					const admin = yield* t.as(t.admin);
					yield* syncAll(t);

					const usedDates = new Set<string>();
					const takeFreeDays = (pool: readonly string[], maxCount: number): string[] => {
						const avail = pool.filter((d) => !usedDates.has(d));
						if (avail.length === 0) return [];
						const n = Math.min(avail.length, 1 + Math.floor(rng() * maxCount));
						const chosen: string[] = [];
						for (let i = 0; i < n; i++) {
							const idx = Math.floor(rng() * avail.length);
							const d = must(avail.splice(idx, 1)[0], 'date');
							usedDates.add(d);
							chosen.push(d);
						}
						return chosen.sort();
					};

					for (let mi = 0; mi < MONTHS.length; mi++) {
						const month = must(MONTHS[mi], 'month');
						const allW = weekdays(month);
						const preW = allW.filter((d) => Number(d.slice(8)) <= 20);
						const postW = allW.filter((d) => Number(d.slice(8)) >= 21);

						if (rng() < 0.75) {
							const ds = takeFreeDays(preW, 2);
							if (ds.length > 0) {
								const slots = ds.flatMap((d) =>
									rng() < 0.4
										? [{ date: d, part: rng() < 0.5 ? ('AM' as const) : ('PM' as const) }]
										: wholeDays(d)
								);
								yield* fileSlots(t, 'NPL', slots);
							}
						}
						if (rng() < 0.9) {
							const ds = takeFreeDays(postW, 3);
							if (ds.length > 0) {
								const slots = ds.flatMap((d) =>
									rng() < 0.4
										? [{ date: d, part: rng() < 0.5 ? ('AM' as const) : ('PM' as const) }]
										: wholeDays(d)
								);
								const chosenCode = rng() < 0.8 ? 'NPL' : 'ANNUAL_LEAVE';
								if (chosenCode === 'NPL') {
									yield* fileSlots(t, 'NPL', slots);
								} else {
									const res = yield* fileSlots(t, 'ANNUAL_LEAVE', slots).pipe(Effect.result);
									if (res._tag === 'Failure') yield* fileSlots(t, 'NPL', slots);
								}
							}
						}
						if (rng() < 0.65) {
							yield* run(t, month);
							yield* deleteRun(t, month);
							if (rng() < 0.5) {
								const ds = takeFreeDays(postW, 1);
								if (ds.length > 0) yield* fileLeave(t, 'NPL', ds);
							}
						}
						yield* pay(t, month);

						if (mi < MONTHS.length - 1) {
							if (rng() < 0.8) {
								const ds = takeFreeDays(postW, 2);
								if (ds.length > 0) yield* fileLeave(t, 'NPL', ds);
							}
							if (rng() < 0.6) {
								const ds = takeFreeDays(preW, 1);
								if (ds.length > 0) yield* fileLeave(t, 'NPL', ds);
							}
							for (let step = 0; step < 2; step++) {
								const allSlotsNow = (yield* storedQuery(t, {
									leave_catalog_entry_day: { limit: 500 }
								})).leave_catalog_entry_day.rows;
								const firstDateOf = new Map<string, string>();
								for (const s of allSlotsNow) {
									const key = String(s.leave_entry_id);
									const d = `${String(s.incurred_on)}:${String(s.part)}`;
									const cur = firstDateOf.get(key);
									if (cur === undefined || d < cur) firstDateOf.set(key, d);
								}
								const entries = [
									...(yield* storedQuery(t, { leave_catalog_entry: { limit: 100 } }))
										.leave_catalog_entry.rows
								].sort((a, b) =>
									`${firstDateOf.get(String(a.id)) ?? ''}:${String(a.catalog_code)}`.localeCompare(
										`${firstDateOf.get(String(b.id)) ?? ''}:${String(b.catalog_code)}`
									)
								);
								if (entries.length === 0 || rng() > 0.75) continue;
								const target = pick(entries);
								const slots = [
									...(yield* storedQuery(t, {
										leave_catalog_entry_day: {
											where: { leave_entry_id: { eq: target.id } },
											limit: 100
										}
									})).leave_catalog_entry_day.rows
								].sort((a, b) =>
									`${String(a.incurred_on)}:${String(a.part)}`.localeCompare(
										`${String(b.incurred_on)}:${String(b.part)}`
									)
								);
								const action = rng();
								if (action < 0.35 && slots.length > 1) {
									const delSlot = pick(slots);
									yield* admin.act({
										'leave_catalog_entry.update': [
											{ target, set: { leave_catalog_entry_day: { delete: [delSlot] } } }
										]
									});
									yield* t.run_due();
								} else if (action < 0.65) {
									const recreatedDates = slots.map((s) => ({
										date: String(s.incurred_on),
										part: s.part === 'AM' ? ('AM' as const) : ('PM' as const)
									}));
									const code = String(target.catalog_code);
									yield* admin.act({ 'leave_catalog_entry.delete': [{ target }] });
									yield* t.run_due();
									if (rng() < 0.45) yield* fileSlots(t, code, recreatedDates);
								} else {
									const nextCode = target.catalog_code === 'NPL' ? 'ANNUAL_LEAVE' : 'NPL';
									if (nextCode === 'NPL' || slots.length <= 4) {
										const res = yield* admin
											.act({
												'leave_catalog_entry.update': [{ target, set: { catalog_code: nextCode } }]
											})
											.pipe(Effect.result);
										if (res._tag === 'Success') yield* t.run_due();
									}
								}
							}
						}
					}

					yield* assertCleanOracle(t, '2026-06-25');

					const runs = (yield* storedQuery(t, { payroll_run: { limit: 20 } })).payroll_run.rows;
					const paidRunIds = new Set(
						runs.filter((r) => r.state === 'PAID').map((r) => String(r.id))
					);
					const allEntries = (yield* storedQuery(t, { leave_catalog_entry: { limit: 200 } }))
						.leave_catalog_entry.rows;
					const codeByEntry = new Map(
						allEntries.map((e) => [String(e.id), String(e.catalog_code)])
					);
					const allSlots = (yield* storedQuery(t, { leave_catalog_entry_day: { limit: 500 } }))
						.leave_catalog_entry_day.rows;

					const nplHalfDaysByMonth = new Map<string, number>();
					for (const slot of allSlots) {
						if (codeByEntry.get(String(slot.leave_entry_id)) !== 'NPL') continue;
						assert.ok(
							slot.payroll_run_id != null && paidRunIds.has(String(slot.payroll_run_id)),
							`Seed ${seedNum}: unsealed or orphan NPL slot ${slot.incurred_on} (${slot.part})`
						);
						const m = String(slot.incurred_on).slice(0, 7);
						nplHalfDaysByMonth.set(m, (nplHalfDaysByMonth.get(m) ?? 0) + 1);
					}

					const slips = (yield* storedQuery(t, { payslip: { limit: 100 } })).payslip.rows;
					let actualTotalNpl = 0;
					for (const s of slips) {
						const breakdown = Schema.decodeUnknownSync(PayslipBreakdown)(s.breakdown);
						for (const l of breakdown.lines) {
							if (l.code === 'NPL' && l.party === 'EMPLOYEE') {
								actualTotalNpl += l.direction === 'DEDUCT' ? -l.amount : l.amount;
							}
						}
					}
					actualTotalNpl = Number(actualTotalNpl.toFixed(2));
					let expectedTotalNpl = 0;
					for (const [m, halfDays] of nplHalfDaysByMonth) {
						expectedTotalNpl -= Number(((halfDays / 2) * myDayCost(SALARY, m)).toFixed(2));
					}
					expectedTotalNpl = Number(expectedTotalNpl.toFixed(2));
					assert.ok(
						Math.abs(actualTotalNpl - expectedTotalNpl) <= 0.05,
						`Seed ${seedNum}: NPL conservation violated: actual=${actualTotalNpl} expected=${expectedTotalNpl}`
					);
				}).pipe(Effect.provide(workspace({ seed, now: '2026-06-25T02:00:00.000Z' })));
			}
		);
	}
});
