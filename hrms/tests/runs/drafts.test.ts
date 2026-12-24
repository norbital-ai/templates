// A draft follows its records: changed while it is worked out, stopped by a formula and put right, or standing still while
// its closing waits for approval.
import assert from 'node:assert/strict';
import { describe, it } from '@effect/vitest';
import { PlainDate } from '@norbital-ai/fuselage';
import { TestWorkspace, type Kit } from '@norbital-ai/fuselage-cli/test';
import { Effect } from 'effect';
import { idOf } from '../../src/lib/reads.ts';
import {
	ENTITY,
	current,
	lawWith,
	pack,
	packTerms,
	refusal,
	ruleFixture,
	storedQuery,
	uuid,
	withSecond,
	workspace
} from '../kit.ts';
import { carriedFor, closed, pay, run, settled, slip, stateOf } from '../pay_kit.ts';

const NOW = '2026-02-20T02:00:00.000Z';
const PERSON = uuid(4);
const FIRST = idOf('employment', uuid(6));
const seed = withSecond({
	...pack('ZX', 'Asia/Kuala_Lumpur', packTerms(3000), {}, [], []),
	...lawWith(ruleFixture('ZX'), {
		statutory_contribution_catalog: {
			// a formula that has no answer for one wage
			FUND: {
				employee_amount:
					'return ctx.subtotals.ORDINARY_WAGES === 1234 ? ctx.lookup.nowhere : ctx.subtotals.ORDINARY_WAGES * 0.05;'
			}
		}
	})
});
const raise = (t: Kit, amount: number) =>
	Effect.gen(function* () {
		const { contract_terms } = yield* storedQuery(t, {
			contract_terms: { where: { employment_id: { eq: FIRST } }, limit: 1 }
		});
		const [target] = contract_terms.rows;
		assert.ok(target !== undefined);
		yield* (yield* t.as(t.admin)).act({
			'contract_terms.update': [{ target, set: { rate: { amount, unit: 'MONTHLY' } } }]
		});
	});
const bonus = (t: Kit, quantity: string, day: Parameters<typeof PlainDate.make>[0]) =>
	t.as(t.admin).pipe(
		Effect.flatMap((admin) =>
			admin.act({
				'adhoc_catalog_entry.create': [
					{
						entity_id: ENTITY,
						employment_id: FIRST,
						catalog_code: 'BONUS',
						description: 'Bonus',
						quantity,
						incurred_on: PlainDate.make(day)
					}
				]
			})
		)
	);
/** Time for a pass or two: while a closing waits for approval, its run is looked at again until someone decides. */
const passes = (t: Kit) =>
	Effect.gen(function* () {
		for (let step = 0; step < 6; step++) {
			yield* t.run_due();
			t.clock.advance('10s');
		}
	});
const basic = (t: Kit, period: string) =>
	slip(t, period, PERSON).pipe(
		Effect.map(({ breakdown }) => breakdown.checkpoints.find((row) => row.code === 'BASIC')?.value)
	);

describe('a draft', () => {
	it.live('changed before it is worked out, a month late, shows the change', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			const admin = yield* t.as(t.admin);
			const { records } = yield* admin.act({
				'payroll_run.create': [{ entity_id: ENTITY, period: '2026-02', kind: 'ON_CYCLE' }]
			});
			yield* raise(t, 3500);
			t.clock.set('2026-03-20T02:00:00.000Z');
			yield* settled(t);
			const [made] = records;
			assert.ok(made !== undefined);
			assert.equal(yield* stateOf(t, { id: idOf('payroll_run', made.id) }), 'DRAFT');
			assert.equal(yield* basic(t, '2026-02'), 3500);
		}).pipe(Effect.provide(workspace({ seed, now: NOW })))
	);

	it.live(
		'a formula stops waits for HR and says why on itself, and is a draft once it is put right',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				const draft = yield* run(t, '2026-02');
				const standing = storedQuery(t, {
					payroll_run: { where: { id: { eq: draft.id } }, fields: ['calculation'], limit: 1 }
				}).pipe(Effect.map(({ payroll_run }) => payroll_run.rows[0]?.calculation));
				yield* raise(t, 1234);
				yield* settled(t);
				assert.equal(yield* stateOf(t, draft), 'PREPARING');
				const stuck = yield* standing;
				assert.ok(
					stuck?.kind === 'stuck' && typeof stuck.reason === 'string' && stuck.reason !== ''
				);
				assert.match(
					(yield* refusal(
						(yield* t.as(t.admin)).act({
							'payroll_run.update': [
								{ target: yield* current(t, 'payroll_run', draft.id), set: { state: 'CLOSED' } }
							]
						})
					)).message,
					/PREPARING/
				);
				yield* raise(t, 4000);
				yield* settled(t);
				assert.equal(yield* stateOf(t, draft), 'DRAFT');
				assert.equal(yield* basic(t, '2026-02'), 4000);
				assert.deepEqual(yield* standing, { kind: 'current' });
			}).pipe(Effect.provide(workspace({ seed, now: NOW })))
	);

	it.live(
		'whose closing waits for approval stands still, and what changed meanwhile is the next run’s',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				const draft = yield* run(t, '2026-02');
				const { net } = yield* slip(t, '2026-02', PERSON);
				const asked = yield* (yield* t.as(t.member(['hr_controller']))).act({
					'payroll_run.update': [
						{ target: yield* current(t, 'payroll_run', draft.id), set: { state: 'CLOSED' } }
					]
				});
				assert.ok(asked.kind === 'pending_approval');
				yield* bonus(t, '200', '2026-02-10');
				yield* passes(t);
				assert.equal((yield* slip(t, '2026-02', PERSON)).net, net);
				// nobody's pay is closed beside it: that run would not know what this one pays
				yield* bonus(t, '100', '2026-02-12');
				const { adhoc_catalog_entry } = yield* storedQuery(t, {
					adhoc_catalog_entry: { where: { quantity: { eq: '100' } }, limit: 1 }
				});
				const admin = yield* t.as(t.admin);
				const { records } = yield* admin.act({
					'payroll_run.create': [
						{
							entity_id: ENTITY,
							period: '2026-02',
							kind: 'OFF_CYCLE',
							adhoc: adhoc_catalog_entry.rows
						}
					]
				});
				yield* passes(t);
				const [beside] = records;
				assert.ok(beside !== undefined);
				const target = yield* current(t, 'payroll_run', idOf('payroll_run', beside.id));
				assert.equal(
					(yield* refusal(
						admin.act({ 'payroll_run.update': [{ target, set: { state: 'CLOSED' } }] })
					)).key,
					'errors.payroll_run_waiting'
				);
				yield* (yield* t.as(t.member(['hr_manager'], { teams: ['hr_manager'] }))).approvals.decide(
					asked.request_id,
					{ decision: 'approve' }
				);
				yield* settled(t);
				assert.equal(yield* stateOf(t, draft), 'CLOSED');
				assert.equal((yield* slip(t, '2026-02', PERSON)).net, net);
				// what no closed run has paid is in every draft, and in one once a run closes
				yield* run(t, '2026-03');
				const carried = carriedFor(t, '2026-03', '2026-02', PERSON).pipe(
					Effect.map((lines) => lines['BONUS/EMPLOYEE'])
				);
				assert.equal(yield* carried, 300);
				yield* closed(t, { id: target.id });
				const { payslip } = yield* storedQuery(t, {
					payslip: {
						where: { payroll_run_id: { eq: target.id } },
						fields: ['gross_earnings'],
						limit: 5
					}
				});
				assert.deepEqual(
					payslip.rows.map((row) => Number(row.gross_earnings)),
					[300]
				);
				assert.equal(yield* carried, undefined);
			}).pipe(Effect.provide(workspace({ seed, now: NOW })))
	);

	it.live('takes no entry a closed run has paid', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			yield* bonus(t, '200', '2026-02-10');
			yield* pay(t, '2026-02');
			const next = yield* run(t, '2026-03');
			const { adhoc_catalog_entry } = yield* storedQuery(t, { adhoc_catalog_entry: { limit: 1 } });
			const [target] = adhoc_catalog_entry.rows;
			assert.ok(target?.payroll_run_id != null);
			const admin = yield* t.as(t.admin);
			// an on-cycle run pays what its month holds, and names nothing
			const moved = yield* refusal(
				admin.act({
					'payroll_run.update': [
						{
							target: yield* current(t, 'payroll_run', next.id),
							set: { adhoc: { link: [target] } }
						}
					]
				})
			);
			assert.equal(moved.key, 'errors.payroll_run_names');
			const again = yield* refusal(
				admin.act({
					'payroll_run.create': [{ entity_id: ENTITY, kind: 'OFF_CYCLE', adhoc: [target] }]
				})
			);
			assert.equal(again.key, 'errors.payroll_run_choose_pays');
		}).pipe(Effect.provide(workspace({ seed, now: NOW })))
	);
});
