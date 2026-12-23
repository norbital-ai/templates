// RFC 0013 8.3: what a pass that fails, or a draft that is deleted, leaves behind. A close cannot be made to land
// between a pass's two writes here (F3): the kit runs a pass whole. What it shows is that there are two.
import assert from 'node:assert/strict';
import { it } from '@effect/vitest';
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
/** The open tasks that say why a run cannot be worked out. */
const told = (t: Kit, draft: { readonly id: string }) =>
	storedQuery(t, {
		obligation: {
			where: { occurrence_key: { like: `payroll_run:${draft.id}:%` }, state: { eq: 'OPEN' } },
			limit: 10
		}
	}).pipe(Effect.map(({ obligation }) => obligation.rows.length));
const basic = (t: Kit) =>
	slip(t, '2026-02').pipe(
		Effect.map(({ breakdown }) => breakdown.checkpoints.find((row) => row.code === 'BASIC')?.value)
	);

it.live.fails(
	'F1: a draft whose pass fails on its first attempt is worked out again, or waits with a task that says why',
	() =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			const draft = yield* run(t, '2026-02');
			yield* raise(t, 3500);
			// the pass the raise starts loses its first read: a failure nothing retries
			const first = ['payroll_run', 'adhoc_catalog_entry', 'obligation'] as const;
			yield* t.fail_next_read(first, 'The database went away.');
			for (let step = 0; step < 6; step++) {
				yield* t.run_due();
				t.clock.advance('10s');
			}
			// the failure was that pass's: the same read goes through now
			yield* storedQuery(t, {
				payroll_run: { limit: 1 },
				adhoc_catalog_entry: { limit: 1 },
				obligation: { limit: 1 }
			});
			const waits = (yield* stateOf(t, draft)) === 'PREPARING' && (yield* told(t, draft)) > 0;
			assert.ok(waits || (yield* basic(t)) === 3500);
		}).pipe(Effect.provide(workspace({ seed, now: NOW })))
);

it.live.fails(
	'F3: a draft that a change reaches is written once, its payslips and its being a draft again together',
	() =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			const draft = yield* run(t, '2026-02');
			yield* raise(t, 3500);
			yield* settled(t);
			assert.equal(yield* basic(t), 3500);
			// between two writes another run of the same people can close, and this one become a draft that knows
			// nothing of it
			assert.equal((yield* current(t, 'payroll_run', draft.id)).revision, draft.revision + 1);
		}).pipe(Effect.provide(workspace({ seed, now: NOW })))
);

it.live.fails('F4: a draft that could not be worked out leaves no task once it is deleted', () =>
	Effect.gen(function* () {
		const t = yield* TestWorkspace;
		const draft = yield* run(t, '2026-02');
		yield* raise(t, 1234);
		yield* settled(t);
		assert.equal(yield* told(t, draft), 1);
		yield* dropped(t, draft);
		assert.equal(yield* told(t, draft), 0);
	}).pipe(Effect.provide(workspace({ seed, now: NOW })))
);
