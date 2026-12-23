// A no-pay day a run priced is corrected on the entry itself: a draft follows, and what changes in a closed month is
// carried by the next run, once. The synthetic rule set is only the fixture: every expected amount is what the run
// itself produced.
import assert from 'node:assert/strict';
import { describe, it } from '@effect/vitest';
import { PlainDate } from '@norbital-ai/fuselage';
import { TestWorkspace, type Kit } from '@norbital-ai/fuselage-cli/test';
import { Effect } from 'effect';
import { idOf } from '../../src/lib/reads.ts';
import { carriedFor, closed, ownLines, pay, run, settled } from '../pay_kit.ts';
import { ENTITY, leaveCreate, pack, storedQuery, uuid, workspace, packTerms } from '../kit.ts';

const STINT = idOf('employment', uuid(6));
const SALARY = 3120;
const seed = pack('MY', 'Asia/Kuala_Lumpur', packTerms(SALARY, 'MANUAL_LABOUR'), {}, [], []);
const whole = (date: string) => [
	{ date, part: 'AM' as const },
	{ date, part: 'PM' as const }
];
const entry = (t: Kit) =>
	t.as(t.admin).pipe(
		Effect.andThen((caller) =>
			caller.act({
				'leave_catalog_entry.create': [
					leaveCreate({
						entity_id: ENTITY,
						employment_id: STINT,
						catalog_code: 'NPL',
						days: whole('2026-06-10')
					})
				]
			})
		)
	);
const theEntry = (t: Kit) =>
	storedQuery(t, { leave_catalog_entry: { limit: 1 } }).pipe(
		Effect.map(({ leave_catalog_entry }) => {
			const [row] = leave_catalog_entry.rows;
			assert.ok(row !== undefined);
			return row;
		})
	);
const deleted = (t: Kit) =>
	Effect.gen(function* () {
		const target = yield* theEntry(t);
		yield* (yield* t.as(t.admin)).act({ 'leave_catalog_entry.delete': [{ target }] });
		yield* t.run_due();
	});
/** Half of the next day off as well. */
const halfAdded = (t: Kit, part: 'AM' | 'PM') =>
	Effect.gen(function* () {
		const target = yield* theEntry(t);
		yield* (yield* t.as(t.admin)).act({
			'leave_catalog_entry.update': [
				{
					target,
					set: {
						leave_catalog_entry_day: {
							create: [{ incurred_on: PlainDate.make('2026-06-11'), part }]
						}
					}
				}
			]
		});
	});

describe('a no-pay day corrected', () => {
	it.live(
		'half a day added under a draft is in it; half a day added once the month is closed is carried by the next run',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				yield* entry(t);
				const june = yield* run(t, '2026-06');
				const day = (yield* ownLines(t, '2026-06'))['NPL/EMPLOYEE'] ?? 0;
				assert.ok(day < 0, String(day));
				yield* halfAdded(t, 'AM');
				yield* settled(t);
				assert.equal((yield* ownLines(t, '2026-06'))['NPL/EMPLOYEE'], day * 1.5);
				yield* closed(t, june);
				yield* halfAdded(t, 'PM');
				yield* run(t, '2026-07');
				assert.equal((yield* carriedFor(t, '2026-07', '2026-06'))['NPL/EMPLOYEE'], day / 2);
			}).pipe(Effect.provide(workspace({ seed, now: '2026-06-20T02:00:00.000Z' })))
	);

	it.live('deleted before any run prices it, the month pays whole', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			yield* entry(t);
			yield* deleted(t);
			yield* run(t, '2026-06');
			const lines = yield* ownLines(t, '2026-06');
			assert.equal(lines['BASIC/EMPLOYEE'], SALARY);
			assert.equal(lines['NPL/EMPLOYEE'], undefined);
		}).pipe(Effect.provide(workspace({ seed, now: '2026-06-20T02:00:00.000Z' })))
	);

	it.live('deleted after payment, the next run gives the day back, once', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			yield* entry(t);
			yield* pay(t, '2026-06');
			const june = (yield* ownLines(t, '2026-06'))['NPL/EMPLOYEE'] ?? 0;
			assert.ok(june < 0, String(june));
			yield* deleted(t);
			// the closed payslip stands
			assert.equal((yield* ownLines(t, '2026-06'))['NPL/EMPLOYEE'], june);
			yield* pay(t, '2026-07');
			// July gives back what June took, though the month is a day longer
			assert.equal((yield* carriedFor(t, '2026-07', '2026-06'))['NPL/EMPLOYEE'], -june);
			yield* run(t, '2026-08');
			assert.deepEqual(yield* carriedFor(t, '2026-08', '2026-06'), {});
			assert.equal((yield* ownLines(t, '2026-08'))['NPL/EMPLOYEE'], undefined);
		}).pipe(Effect.provide(workspace({ seed, now: '2026-07-20T02:00:00.000Z' })))
	);
});
