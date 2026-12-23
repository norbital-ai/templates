// A closed month corrected at its source: every run works the closed months out again on the records as they stand, and
// carries the difference. Every case goes through the models' own acts; the law pack is only the fixture, and a figure
// is compared with a history in which the record was never wrong.
import assert from 'node:assert/strict';
import { describe, it } from '@effect/vitest';
import { Instant, PlainDate } from '@norbital-ai/fuselage';
import { TestWorkspace, type Kit } from '@norbital-ai/fuselage-cli/test';
import { Effect } from 'effect';
import {
	EMPLOYMENT,
	carriedFor,
	cents,
	claimed,
	closed,
	dropped,
	net,
	overtimeKeyed,
	ownLines,
	pay,
	rostered,
	run,
	settled,
	signed,
	slip,
	claimAt
} from '../pay_kit.ts';
import { ENTITY, lawWith, workspace, storedQuery } from '../kit.ts';

const NOW = '2026-03-20T02:00:00.000Z';
const OVERTIME_DAY = '2026-02-10';
const seed = (overtime: boolean) =>
	rostered(['2026-02', '2026-03'], overtime ? OVERTIME_DAY : undefined);
type Seed = ReturnType<typeof rostered>;

/** The same months paid with no correction at all, on another seed: what the corrected history must add up to. */
const neverWrong = (from: Seed, paidMonths: readonly string[], last: string, now = NOW) =>
	Effect.gen(function* () {
		const t = yield* TestWorkspace;
		for (const month of paidMonths) yield* pay(t, month);
		yield* run(t, last);
		return yield* net(t, ...paidMonths, last);
	}).pipe(Effect.provide(workspace({ seed: from, now })));

/** What was paid for February and for March, whichever payslip holds it, by line. */
const paidByMonth = (t: Kit) =>
	Effect.gen(function* () {
		const february = new Map(Object.entries(yield* ownLines(t, '2026-02')));
		for (const [line, amount] of Object.entries(yield* carriedFor(t, '2026-03', '2026-02')))
			february.set(line, cents((february.get(line) ?? 0) + amount));
		return { february: Object.fromEntries(february), march: yield* ownLines(t, '2026-03') };
	});

describe('a closed month corrected at its source', () => {
	it.live(
		'missed overtime keyed after its month is closed is carried by the next run, tagged with its month',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				yield* pay(t, '2026-02');
				const before = yield* slip(t, '2026-02');

				const { roster_entry } = yield* storedQuery(t, {
					roster_entry: { where: { work_date: { eq: OVERTIME_DAY } }, limit: 1 }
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
										start: Instant.unsafe(`${OVERTIME_DAY}T00:00:00.000Z`),
										end: Instant.unsafe(`${OVERTIME_DAY}T10:00:00.000Z`)
									}
								],
								planned_overtime_intervals: [
									{
										start: Instant.unsafe(`${OVERTIME_DAY}T08:00:00.000Z`),
										end: Instant.unsafe(`${OVERTIME_DAY}T10:00:00.000Z`)
									}
								]
							}
						}
					]
				});

				yield* run(t, '2026-03');
				assert.deepEqual(yield* slip(t, '2026-02'), before, 'the closed payslip stands');
				const carried = (yield* slip(t, '2026-03')).breakdown.lines.filter(
					(line) => line.period === '2026-02'
				);
				assert.ok(
					carried.some(
						(line) => line.code === 'OVERTIME' && line.direction === 'ADD' && line.amount > 0
					),
					'overtime for February is on the March payslip'
				);
				return {
					march: (yield* slip(t, '2026-03')).net,
					february: before.net,
					carried: carried.map((line) => [line.code, line.party, signed(line)])
				};
			}).pipe(
				Effect.provide(workspace({ seed: seed(false), now: NOW })),
				Effect.flatMap((corrected) =>
					// a history in which the overtime was keyed in time
					Effect.gen(function* () {
						const t = yield* TestWorkspace;
						yield* pay(t, '2026-02');
						yield* run(t, '2026-03');
						const total = (yield* slip(t, '2026-02')).net + (yield* slip(t, '2026-03')).net;
						assert.equal(
							Number((corrected.february + corrected.march).toFixed(2)),
							Number(total.toFixed(2)),
							`paid in all equals a history that was never wrong; carried ${JSON.stringify(corrected.carried)}`
						);
					}).pipe(Effect.provide(workspace({ seed: seed(true), now: NOW })))
				)
			)
	);

	it.live(
		'what a run carries belongs to the month it is tagged with: each month adds up to a history never wrong',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				yield* pay(t, '2026-02');
				yield* overtimeKeyed(t, OVERTIME_DAY);
				yield* run(t, '2026-03');
				return yield* paidByMonth(t);
			}).pipe(
				Effect.provide(workspace({ seed: seed(false), now: NOW })),
				Effect.flatMap((corrected) =>
					Effect.gen(function* () {
						const t = yield* TestWorkspace;
						yield* pay(t, '2026-02');
						yield* run(t, '2026-03');
						assert.deepEqual(corrected, yield* paidByMonth(t));
					}).pipe(Effect.provide(workspace({ seed: seed(true), now: NOW })))
				)
			)
	);

	it.live(
		'a claim a run paid is deleted: the next run takes back exactly what was paid for it',
		() => {
			const from = seed(false);
			return Effect.gen(function* () {
				const t = yield* TestWorkspace;
				const made = yield* claimed(t, 120, '2026-02-12');
				yield* pay(t, '2026-02');
				yield* (yield* t.as(t.admin)).act({
					'claim_catalog_entry.delete': [{ target: yield* claimAt(t, made) }]
				});
				yield* run(t, '2026-03');
				assert.deepEqual(yield* carriedFor(t, '2026-03', '2026-02'), {
					'MEDICAL_CLAIM/EMPLOYEE': -120
				});
				return yield* net(t, '2026-02', '2026-03');
			}).pipe(
				Effect.provide(workspace({ seed: from, now: NOW })),
				Effect.flatMap((corrected) =>
					neverWrong(from, ['2026-02'], '2026-03').pipe(
						Effect.map((never) => assert.equal(corrected, never))
					)
				)
			);
		}
	);

	it.live(
		'a paid claim moved to the month of the next run: taken back for the month it left, paid by the month it joined',
		() => {
			const from = seed(false);
			return Effect.gen(function* () {
				const t = yield* TestWorkspace;
				const made = yield* claimed(t, 120, '2026-02-12');
				yield* pay(t, '2026-02');
				yield* (yield* t.as(t.admin)).act({
					'claim_catalog_entry.update': [
						{ target: yield* claimAt(t, made), set: { incurred_on: PlainDate.make('2026-03-05') } }
					]
				});
				yield* run(t, '2026-03');
				const march = yield* slip(t, '2026-03');
				assert.deepEqual(yield* carriedFor(t, '2026-03', '2026-02'), {
					'MEDICAL_CLAIM/EMPLOYEE': -120
				});
				assert.ok(
					march.breakdown.lines.some(
						(line) =>
							line.code === 'MEDICAL_CLAIM' && line.period === undefined && line.amount === 120
					),
					'March pays the claim as its own'
				);
			}).pipe(Effect.provide(workspace({ seed: from, now: NOW })));
		}
	);

	it.live(
		'edited many times and back to what it was: an open draft follows each edit, and carries nothing in the end',
		() => {
			const from = seed(false);
			return Effect.gen(function* () {
				const t = yield* TestWorkspace;
				const made = yield* claimed(t, 120, '2026-02-12');
				yield* pay(t, '2026-02');
				yield* run(t, '2026-03');
				for (const quantity of [200, 80]) {
					yield* (yield* t.as(t.admin)).act({
						'claim_catalog_entry.update': [
							{ target: yield* claimAt(t, made), set: { quantity: String(quantity) } }
						]
					});
					yield* settled(t);
					assert.deepEqual(yield* carriedFor(t, '2026-03', '2026-02'), {
						'MEDICAL_CLAIM/EMPLOYEE': quantity - 120
					});
				}
				yield* (yield* t.as(t.admin)).act({
					'claim_catalog_entry.update': [
						{ target: yield* claimAt(t, made), set: { quantity: '120' } }
					]
				});
				yield* settled(t);
				assert.deepEqual(yield* carriedFor(t, '2026-03', '2026-02'), {});
			}).pipe(Effect.provide(workspace({ seed: from, now: NOW })));
		}
	);

	it.live('a draft that carried is deleted, and the one made again is the same payslip', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			yield* pay(t, '2026-02');
			yield* overtimeKeyed(t, OVERTIME_DAY);
			const first = yield* run(t, '2026-03');
			const made = yield* slip(t, '2026-03');
			yield* dropped(t, first);
			yield* run(t, '2026-03');
			assert.deepEqual(yield* slip(t, '2026-03'), made);
		}).pipe(Effect.provide(workspace({ seed: seed(false), now: NOW })))
	);

	it.live(
		'a recovery past the month’s deduction cap refuses the closing: it stays a draft, and HR spreads it by hand',
		() => {
			const from = rostered(['2026-02', '2026-03', '2026-04'], undefined, 2800, 'ZQ');
			const now = '2026-04-20T02:00:00.000Z';
			return Effect.gen(function* () {
				const t = yield* TestWorkspace;
				yield* (yield* t.as(t.admin)).act({
					'adhoc_catalog_entry.create': [
						{
							entity_id: ENTITY,
							employment_id: EMPLOYMENT,
							catalog_code: 'BONUS',
							description: 'Paid by mistake',
							quantity: '4000',
							unit: 'MONEY',
							incurred_on: PlainDate.make('2026-02-20')
						}
					]
				});
				yield* t.run_due();
				yield* pay(t, '2026-02');
				const { adhoc_catalog_entry } = yield* storedQuery(t, {
					adhoc_catalog_entry: { limit: 10 }
				});
				const [bonus] = adhoc_catalog_entry.rows;
				assert.ok(bonus !== undefined);
				yield* (yield* t.as(t.admin)).act({ 'adhoc_catalog_entry.delete': [{ target: bonus }] });
				const march = yield* run(t, '2026-03');
				// taking the 4000 back at once is past the month's 50% deduction cap: the run cannot be closed, and HR
				// spreads the correction by hand (owner, 2026-12-08)
				assert.match(
					String(yield* Effect.flip(closed(t, march))),
					/monthly deduction cap exceeded/
				);
				const { payroll_run } = yield* storedQuery(t, {
					payroll_run: { where: { period: { eq: '2026-03' } }, limit: 5 }
				});
				assert.deepEqual(
					payroll_run.rows.map((row) => row.state),
					['DRAFT']
				);
			}).pipe(Effect.provide(workspace({ seed: from, now })));
		}
	);

	it.live(
		'a deduction larger than the pay, with nothing corrected: net pay stops at zero, and the next run takes the rest',
		() => {
			const from = lawWith(rostered(['2026-03', '2026-04']), {
				adhoc_catalog: {
					NOTICE_INDEMNITY: {
						lookup: {},
						subtotal: 'NET',
						party: 'EMPLOYEE',
						direction: 'DEDUCT',
						description: 'A one-off recovery.',
						conversion: 'return ctx.entry.quantity;'
					}
				}
			});
			return Effect.gen(function* () {
				const t = yield* TestWorkspace;
				yield* (yield* t.as(t.admin)).act({
					'adhoc_catalog_entry.create': [
						{
							entity_id: ENTITY,
							employment_id: EMPLOYMENT,
							catalog_code: 'NOTICE_INDEMNITY',
							description: 'Notice not served',
							quantity: '5000',
							unit: 'MONEY',
							incurred_on: PlainDate.make('2026-03-20')
						}
					]
				});
				yield* t.run_due();
				yield* pay(t, '2026-03');
				const march = yield* slip(t, '2026-03');
				assert.equal(march.net, 0);
				const deferred = march.breakdown.lines.find((line) => line.code === 'RECOVERY_CARRIED');
				assert.ok(deferred !== undefined && deferred.amount > 0);
				yield* run(t, '2026-04');
				assert.deepEqual(yield* carriedFor(t, '2026-04', '2026-03'), {
					'RECOVERY_CARRIED/EMPLOYEE': -cents(deferred.amount)
				});
			}).pipe(Effect.provide(workspace({ seed: from, now: '2026-04-20T02:00:00.000Z' })));
		}
	);

	it.live('a correction after its tax year closed is carried; the new year stays as it was', () => {
		const months = ['2025-12', '2026-01', '2026-02'];
		const day = '2025-12-09';
		return Effect.gen(function* () {
			const t = yield* TestWorkspace;
			yield* pay(t, '2025-12');
			yield* pay(t, '2026-01');
			yield* overtimeKeyed(t, day);
			yield* run(t, '2026-02');
			const december = yield* carriedFor(t, '2026-02', '2025-12');
			assert.ok((december['OVERTIME/EMPLOYEE'] ?? 0) > 0);
			assert.deepEqual(
				yield* carriedFor(t, '2026-02', '2026-01'),
				{},
				'the new year reads nothing of it'
			);
			return yield* net(t, ...months);
		}).pipe(
			Effect.provide(workspace({ seed: rostered(months), now: '2026-02-20T02:00:00.000Z' })),
			Effect.flatMap((corrected) =>
				neverWrong(
					rostered(months, day),
					['2025-12', '2026-01'],
					'2026-02',
					'2026-02-20T02:00:00.000Z'
				).pipe(Effect.map((never) => assert.equal(corrected, never)))
			)
		);
	});
});
