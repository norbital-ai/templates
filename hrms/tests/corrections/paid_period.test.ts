// What a payslip does with what it carries, beside the sums the lives prove (`tests/lives/`): a draft made again, a
// recovery past the deduction cap, and pay that would end below zero. Every case goes through the models' own acts; the
// law pack is only the fixture.
import assert from 'node:assert/strict';
import { describe, it } from '@effect/vitest';
import { PlainDate } from '@norbital-ai/fuselage';
import { TestWorkspace } from '@norbital-ai/fuselage-cli/test';
import { Effect } from 'effect';
import { books } from '../books.ts';
import {
	EMPLOYMENT,
	carriedFor,
	cents,
	closed,
	dropped,
	overtimeKeyed,
	pay,
	rostered,
	run,
	slip
} from '../pay_kit.ts';
import { ENTITY, lawWith, workspace, storedQuery, Company } from '../kit.ts';

const NOW = '2026-03-20T02:00:00.000Z';
const OVERTIME_DAY = '2026-02-10';
const seed = (overtime: boolean) =>
	rostered(['2026-02', '2026-03'], overtime ? OVERTIME_DAY : undefined);

describe('a closed month corrected at its source', () => {
	it.live('a draft that carried is deleted, and the one made again is the same payslip', () =>
		Effect.gen(function* () {
			const t = yield* Company;
			yield* pay(t, '2026-02');
			yield* overtimeKeyed(t, OVERTIME_DAY);
			const first = yield* run(t, '2026-03');
			const made = yield* slip(t, '2026-03');
			yield* dropped(t, first);
			yield* run(t, '2026-03');
			assert.deepEqual(yield* slip(t, '2026-03'), made);
		}).pipe(Effect.provide(books({ seed: seed(false), now: NOW })))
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
				const t = yield* Company;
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
			}).pipe(Effect.provide(books({ seed: from, now: '2026-04-20T02:00:00.000Z' })));
		}
	);
});
