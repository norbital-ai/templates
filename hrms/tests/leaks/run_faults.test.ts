// RFC 0013 8.3: what a pass that fails, or a draft that is deleted, leaves behind. A close cannot be made to land
// inside a pass here (F3): the kit runs a step whole. What it shows is that a page is one write.
import assert from 'node:assert/strict';
import { it } from '@effect/vitest';
import type { Id } from '@norbital-ai/fuselage';
import { TestWorkspace, type Kit } from '@norbital-ai/fuselage-cli/test';
import { Effect } from 'effect';
import { idOf } from '../../src/lib/reads.ts';
import {
	current,
	lawWith,
	pack,
	packTerms,
	ruleFixture,
	storedQuery,
	uuid,
	workspace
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
		const { contract_terms } = yield* storedQuery(t, {
			contract_terms: { where: { employment_id: { eq: FIRST } }, limit: 1 }
		});
		const [target] = contract_terms.rows;
		assert.ok(target !== undefined);
		yield* (yield* t.as(t.admin)).act({
			'contract_terms.update': [{ target, set: { rate: { amount, unit: 'MONTHLY' } } }]
		});
	});
/** Where a run says its calculation stands. */
const standing = (t: Kit, { id }: { readonly id: Id<'payroll_run'> }) =>
	storedQuery(t, {
		payroll_run: { where: { id: { eq: id } }, fields: ['calculation'], limit: 1 }
	}).pipe(
		Effect.map(({ payroll_run }) => {
			const [held] = payroll_run.rows;
			assert.ok(held !== undefined);
			return held.calculation;
		})
	);
/** The tasks that name a run: one that cannot be worked out raises none. */
const told = (t: Kit, draft: { readonly id: string }) =>
	storedQuery(t, {
		obligation: { where: { occurrence_key: { like: `%${draft.id}%` } }, limit: 10 }
	}).pipe(Effect.map(({ obligation }) => obligation.rows.length));
const basic = (t: Kit) =>
	slip(t, '2026-02').pipe(
		Effect.map(({ breakdown }) => breakdown.checkpoints.find((row) => row.code === 'BASIC')?.value)
	);

it.live(
	'F1: a draft whose pass fails on its first attempt is worked out again, or waits and says on itself that it failed',
	() =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			const draft = yield* run(t, '2026-02');
			yield* raise(t, 3500);
			// the pass the raise starts loses its first read: a failure nothing retries
			const first = ['payroll_run', 'adhoc_catalog_entry'] as const;
			yield* t.fail_next_read(first, 'The database went away.');
			for (let step = 0; step < 6; step++) {
				yield* t.run_due();
				t.clock.advance('10s');
			}
			// the failure was that pass's: the same read goes through now
			yield* storedQuery(t, {
				payroll_run: { limit: 1 },
				adhoc_catalog_entry: { limit: 1 }
			});
			const waits =
				(yield* stateOf(t, draft)) === 'PREPARING' && (yield* standing(t, draft)).kind === 'stuck';
			assert.ok(waits || (yield* basic(t)) === 3500);
		}).pipe(Effect.provide(workspace({ seed, now: NOW })))
);

it.live(
	'F3: a draft that a change reaches is written once by its pass, its payslips and its being a draft again together',
	() =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			const draft = yield* run(t, '2026-02');
			yield* raise(t, 3500);
			// the change is taken in: the run says whom it has to go through again, on the payslips it had
			t.clock.advance('10s');
			assert.deepEqual((yield* t.run_due()).failed, []);
			const reached = yield* current(t, 'payroll_run', draft.id);
			assert.equal(reached.revision, draft.revision + 1);
			assert.equal(yield* stateOf(t, draft), 'PREPARING');
			assert.equal((yield* standing(t, draft)).kind, 'working');
			assert.equal(yield* basic(t), 3000);
			// its pass, a step: nothing else the raise set off is due yet
			t.clock.advance('5s');
			assert.deepEqual((yield* t.run_due()).failed, []);
			assert.equal(yield* basic(t), 3500);
			assert.equal(yield* stateOf(t, draft), 'DRAFT');
			assert.equal((yield* standing(t, draft)).kind, 'current');
			// between two writes another run of the same people could close, and this one become a draft that knows
			// nothing of it
			assert.equal((yield* current(t, 'payroll_run', draft.id)).revision, reached.revision + 1);
		}).pipe(Effect.provide(workspace({ seed, now: NOW })))
);

it.live(
	'F4: a draft that cannot be worked out says why on itself, and nothing is left of it once it is deleted',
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
