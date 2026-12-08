// Upfront full-year annual leave entitlement with automatic early-exit recovery: when a leave year opens (including
// Year 1), the employee receives the full annual entitlement upfront. If they resign or leave early having taken more
// days than their completed service prorated to the exit date earned, the final payslip automatically recovers the
// excess days (`take_back: true`) and leaves the balance at zero.
import assert from 'node:assert/strict';
import { describe, it } from '@effect/vitest';
import { PlainDate } from '@norbital-ai/fuselage';
import { TestWorkspace, type Kit } from '@norbital-ai/fuselage-cli/test';
import { Effect } from 'effect';
import { idOf } from '../../src/lib/reads.ts';
import { cents, pay, signed, slip } from '../amendment_kit.ts';
import {
	EMPLOYMENT,
	ENTITY,
	accountsIn,
	current,
	leaveCreate,
	ledgerWhole,
	measureOf,
	pack,
	packTerms,
	syncAll,
	wholeDays,
	workspace
} from '../kit.ts';

const STINT = idOf('employment', EMPLOYMENT);
const LEAVE = 'ANNUAL_LEAVE';

const hiredPack = (code: 'MY' | 'SG', zone: string, monthly: number, hiredOn: string) => {
	const base = pack(
		code,
		zone,
		packTerms(monthly, code === 'MY' ? 'MANUAL_LABOUR' : undefined),
		code === 'SG' ? { residency_status: 'CITIZEN' } : {},
		[],
		[]
	);
	return {
		...base,
		employment: (base.employment ?? []).map((row) => ({
			...row,
			service_started_on: hiredOn,
			effective_range: { from: hiredOn, to: null }
		})),
		contract_terms: (base.contract_terms ?? []).map((row) => ({
			...row,
			effective_from: hiredOn
		})),
		statutory_parameters: (base.statutory_parameters ?? []).map((row) => ({
			...row,
			effective_from: hiredOn
		}))
	};
};

const entitled = (t: Kit) =>
	accountsIn(t).pipe(Effect.map((accounts) => measureOf(accounts, 'leave', LEAVE, 'entitled')));

const remaining = (t: Kit) =>
	accountsIn(t).pipe(
		Effect.map(
			(accounts) =>
				measureOf(accounts, 'leave', LEAVE, 'entitled') -
				measureOf(accounts, 'leave', LEAVE, 'used')
		)
	);

const takeLeave = (t: Kit, dates: readonly string[]) =>
	Effect.gen(function* () {
		yield* (yield* t.as(t.admin)).act({
			'leave_catalog_entry.create': [
				leaveCreate({
					entity_id: ENTITY,
					employment_id: STINT,
					catalog_code: LEAVE,
					days: wholeDays(...dates)
				})
			]
		});
		yield* t.run_due();
	});

const resignOn = (t: Kit, hiredOn: string, exitDate: string) =>
	Effect.gen(function* () {
		const target = yield* current(t, 'employment', STINT);
		yield* (yield* t.as(t.admin)).act({
			'employment.update': [
				{
					target,
					set: {
						effective_range: {
							from: PlainDate.unsafe(hiredOn),
							to: PlainDate.unsafe(exitDate)
						},
						reason: 'Resignation'
					}
				}
			]
		});
		yield* t.run_due();
	});

describe('upfront full-year annual leave and early-exit recovery', () => {
	it.live(
		'MY Year 1 newcomer receives full 8 days upfront; taking 6 days and resigning after 4 months recovers 3 excess days on final payslip',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				yield* syncAll(t);
				// Day 1 of Year 1: full 8 days granted upfront
				assert.equal(yield* entitled(t), 8);
				assert.equal(yield* remaining(t), 8);

				// Employee takes 6 days of annual leave in February (6 working days Mon-Sat)
				yield* takeLeave(t, [
					'2026-02-02',
					'2026-02-03',
					'2026-02-04',
					'2026-02-05',
					'2026-02-06',
					'2026-02-09'
				]);
				assert.equal(yield* remaining(t), 2);

				// Resigns effective 2026-04-30 (4 completed months -> round(8 * 4 / 12) = 3 days earned; 6 taken -> -3 days)
				yield* resignOn(t, '2026-01-01', '2026-04-30');
				assert.equal(yield* entitled(t), 3);
				assert.equal(yield* remaining(t), -3);

				// Final payslip (2026-04) automatically takes back the 3 over-taken days and zeroes the balance
				yield* pay(t, '2026-04');
				const finalSlip = yield* slip(t, '2026-04');
				const leaveLines = finalSlip.breakdown.lines.filter(
					(line) => line.code === LEAVE && line.period === undefined
				);
				const netLeave = cents(leaveLines.reduce((sum, line) => sum + signed(line), 0));
				assert.ok(
					netLeave < 0,
					`expected negative leave recovery on final payslip, got ${netLeave}`
				);
				assert.deepEqual(
					(finalSlip.breakdown.cash_out ?? []).map((row) => [row.code, row.amount]),
					[[LEAVE, -3]]
				);
				assert.equal(yield* remaining(t), 0);
				yield* ledgerWhole(t);
			}).pipe(
				Effect.provide(
					workspace({
						seed: hiredPack('MY', 'Asia/Kuala_Lumpur', 3120, '2026-01-01'),
						now: '2026-01-15T02:00:00.000Z'
					})
				)
			)
	);

	it.live(
		'SG Year 1 newcomer receives full 7 days upfront; leaving before 3 months prorates to 0 and recovers all taken days on final payslip',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				yield* syncAll(t);
				// Day 1 of Year 1: full 7 days granted upfront
				assert.equal(yield* entitled(t), 7);
				assert.equal(yield* remaining(t), 7);

				// Takes 5 days in February
				yield* takeLeave(t, ['2026-02-02', '2026-02-03', '2026-02-04', '2026-02-05', '2026-02-06']);
				assert.equal(yield* remaining(t), 2);

				// Resigns effective 2026-02-28 (2 completed months < 3 -> 0 statutory entitlement -> -5 days)
				yield* resignOn(t, '2026-01-01', '2026-02-28');
				assert.equal(yield* entitled(t), 0);
				assert.equal(yield* remaining(t), -5);

				yield* pay(t, '2026-02');
				const finalSlip = yield* slip(t, '2026-02');
				const leavePay = cents(
					finalSlip.breakdown.lines
						.filter((line) => line.code === LEAVE && line.period === undefined)
						.reduce((sum, line) => sum + signed(line), 0)
				);
				assert.ok(
					leavePay < 0,
					`expected negative leave recovery on final payslip, got ${leavePay}`
				);
				assert.deepEqual(
					(finalSlip.breakdown.cash_out ?? []).map((row) => [row.code, row.amount]),
					[[LEAVE, -5]]
				);
				assert.equal(yield* remaining(t), 0);
				yield* ledgerWhole(t);
			}).pipe(
				Effect.provide(
					workspace({
						seed: hiredPack('SG', 'Asia/Singapore', 3600, '2026-01-01'),
						now: '2026-01-15T02:00:00.000Z'
					})
				)
			)
	);

	it.live(
		'SG Year 1 newcomer resigning at 6 months prorates to 4 days and recovers 1 excess day on final payslip',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				yield* syncAll(t);
				assert.equal(yield* entitled(t), 7);

				// Takes 5 days in February
				yield* takeLeave(t, ['2026-02-02', '2026-02-03', '2026-02-04', '2026-02-05', '2026-02-06']);
				// Resigns at 6 completed months -> Math.round(7 * 6 / 12) = 4 days earned -> -1 day over-taken
				yield* resignOn(t, '2026-01-01', '2026-06-30');
				assert.equal(yield* entitled(t), 4);
				assert.equal(yield* remaining(t), -1);

				yield* pay(t, '2026-06');
				const finalSlip = yield* slip(t, '2026-06');
				assert.deepEqual(
					(finalSlip.breakdown.cash_out ?? []).map((row) => [row.code, row.amount]),
					[[LEAVE, -1]]
				);
				assert.equal(yield* remaining(t), 0);
				yield* ledgerWhole(t);
			}).pipe(
				Effect.provide(
					workspace({
						seed: hiredPack('SG', 'Asia/Singapore', 3600, '2026-01-01'),
						now: '2026-01-15T02:00:00.000Z'
					})
				)
			)
	);
});
