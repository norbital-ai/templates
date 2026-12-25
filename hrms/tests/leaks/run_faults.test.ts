// What a pass that fails, or a draft that is deleted, leaves behind. A close cannot be made to land
// inside a pass here: the kit runs a step whole. What it shows is that a page is one write. A run that nothing was
// heard of for half an hour says it failed: a step that still has its turn works it out all the same.
import assert from 'node:assert/strict';
import { it } from '@effect/vitest';
import type { Id } from '@norbital-ai/fuselage';
import { TestWorkspace, type Kit } from '@norbital-ai/fuselage-cli/test';
import { Effect, Schema } from 'effect';
import { idOf } from '../../src/lib/reads.ts';
import {
	ENTITY,
	current,
	lawWith,
	pack,
	packTerms,
	ruleFixture,
	uuid,
	workspace,
	dueFailing
} from '../kit.ts';
import { dropped, run, settled, slip, stateOf } from '../pay_kit.ts';

const NOW = '2026-02-20T02:00:00.000Z';
const FIRST = idOf('employment', uuid(6));
const seed = {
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
};
const raise = (t: Kit, amount: number) =>
	Effect.gen(function* () {
		const contract_terms = yield* t.stored_query.contract_terms({
			name: 'row',
			where: { employment_id: { eq: FIRST } },
			limit: 1
		});
		const [target] = contract_terms.rows;
		assert.ok(target !== undefined);
		yield* (yield* t.as(t.admin)).update.contract_terms([
			{ target, set: { rate: { amount, unit: 'MONTHLY' } } }
		]);
	});
/** Where a run says its calculation stands. */
const standing = (t: Kit, { id }: { readonly id: Id<'payroll_run'> }) =>
	t.stored_query.payroll_run({ name: 'row', where: { id: { eq: id } }, limit: 1 }).pipe(
		Effect.map((payroll_run) => {
			const [held] = payroll_run.rows;
			assert.ok(held !== undefined);
			return held.calculation;
		})
	);
/** The tasks that name a run: one that cannot be worked out raises none. */
const told = (t: Kit, draft: { readonly id: string }) =>
	t.stored_query
		.obligation({ name: 'row', where: { occurrence_key: { like: `%${draft.id}%` } }, limit: 10 })
		.pipe(Effect.map((obligation) => obligation.rows.length));
const basic = (t: Kit) =>
	slip(t, '2026-02').pipe(
		Effect.map(({ breakdown }) => breakdown.checkpoints.find((row) => row.code === 'BASIC')?.value)
	);

it.live(
	'a draft whose pass fails on its first attempt is worked out again, or waits and says on itself that it failed',
	() =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			const draft = yield* run(t, '2026-02');
			yield* raise(t, 3500);
			// the pass the raise starts loses its first read: a failure nothing retries
			const first = ['payroll_run', 'adhoc_catalog_entry'] as const;
			yield* t.fail_next_read(first, 'The database went away.');
			const failed: string[] = [];
			for (let step = 0; step < 6; step++) {
				failed.push(...(yield* dueFailing(t, 'payroll_calculation')));
				t.clock.advance('10s');
			}
			assert.deepEqual(failed, ['The database went away.']);
			// the failure was that pass's: the same read goes through now
			yield* Effect.all(
				{
					payroll_run: t.stored_query.payroll_run({ name: 'row', limit: 1 }),
					adhoc_catalog_entry: t.stored_query.adhoc_catalog_entry({ name: 'row', limit: 1 })
				},
				{ concurrency: 'unbounded' }
			);
			const waits =
				(yield* stateOf(t, draft)) === 'PREPARING' && (yield* standing(t, draft)).kind === 'stuck';
			assert.ok(waits || (yield* basic(t)) === 3500);
		}).pipe(Effect.provide(workspace({ seed, now: NOW })))
);

it.live(
	'a draft that a change reaches is written once by its pass, its payslips and its being a draft again together',
	() =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			const draft = yield* run(t, '2026-02');
			yield* raise(t, 3500);
			// the change is taken in: the run says whom it has to go through again, on the payslips it had
			t.clock.advance('10s');
			yield* t.run_due();
			const reached = yield* current(t.stored_query.payroll_run, draft.id);
			assert.equal(reached.revision, draft.revision + 1);
			assert.equal(yield* stateOf(t, draft), 'PREPARING');
			assert.equal((yield* standing(t, draft)).kind, 'working');
			assert.equal(yield* basic(t), 3000);
			// its pass, a step: nothing else the raise set off is due yet
			t.clock.advance('5s');
			yield* t.run_due();
			assert.equal(yield* basic(t), 3500);
			assert.equal(yield* stateOf(t, draft), 'DRAFT');
			assert.equal((yield* standing(t, draft)).kind, 'current');
			// between two writes another run of the same people could close, and this one become a draft that knows
			// nothing of it
			assert.equal(
				(yield* current(t.stored_query.payroll_run, draft.id)).revision,
				reached.revision + 1
			);
		}).pipe(Effect.provide(workspace({ seed, now: NOW })))
);

it.live(
	'a draft that cannot be worked out says why on itself, and nothing is left of it once it is deleted',
	() =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			const draft = yield* run(t, '2026-02');
			yield* raise(t, 1234);
			yield* settled(t);
			assert.equal(yield* stateOf(t, draft), 'PREPARING');
			const stuck = yield* standing(t, draft);
			assert.ok(stuck.kind === 'stuck' && typeof stuck.reason === 'string' && stuck.reason !== '');
			assert.equal(yield* told(t, draft), 0);
			yield* dropped(t, draft);
			assert.equal(yield* told(t, draft), 0);
		}).pipe(Effect.provide(workspace({ seed, now: NOW })))
);

it.live(
	'a draft made as the workspace stops for half an hour is worked out once it works again',
	() =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			const { records } = yield* (yield* t.as(t.admin)).create.payroll_run([
				{ entity_id: ENTITY, period: '2026-02', kind: 'ON_CYCLE' }
			]);
			const [made] = records;
			assert.ok(made !== undefined);
			const draft = { id: idOf('payroll_run', made.id) };
			// nothing runs meanwhile. Then all of it is due at once: the quarter of an hour that starts its pass again, the
			// half hour that says it failed, and after them the first step it was owed all along
			t.clock.advance('31min');
			yield* settled(t);
			assert.equal(yield* stateOf(t, draft), 'DRAFT');
			assert.deepEqual(yield* standing(t, draft), { kind: 'current' });
			assert.equal(yield* basic(t), 3000);
		}).pipe(Effect.provide(workspace({ seed, now: NOW })))
);

it.live(
	'drafts a change reached as the host died say together that they failed, and are worked out once it is back',
	() =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			const drafts = [yield* run(t, '2026-01'), yield* run(t, '2026-02')];
			yield* raise(t, 3500);
			// the step that takes the raise in dies with the host as it ends: both runs say whom they have to go through
			// again, and the steps it asked for are lost with it
			const taking = yield* t.db.value(Schema.String, {
				text: `SELECT id::text FROM sys_run WHERE automation = 'payroll_calculation' AND cause = 'write' AND state = 'queued'`,
				params: []
			});
			t.clock.advance('10s');
			yield* t.crash(taking);
			for (const draft of drafts) assert.equal((yield* standing(t, draft)).kind, 'working');
			// it holds the one place a step runs in until its lease is up, half an hour on. By then nothing was heard of
			// either run for as long: both say so, in one write
			t.clock.advance('30min');
			yield* t.run_due();
			for (const draft of drafts) assert.deepEqual(yield* standing(t, draft), { kind: 'stuck' });
			// the step that died ran again first and asked for theirs: nothing failed, and neither run is left waiting
			yield* settled(t);
			for (const draft of drafts) {
				assert.equal(yield* stateOf(t, draft), 'DRAFT');
				assert.deepEqual(yield* standing(t, draft), { kind: 'current' });
			}
			assert.equal(yield* basic(t), 3500);
		}).pipe(Effect.provide(workspace({ seed, now: NOW })))
);
