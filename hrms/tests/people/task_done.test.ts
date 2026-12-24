import assert from 'node:assert/strict';
import { it } from '@effect/vitest';
import { TestWorkspace } from '@norbital-ai/fuselage-cli/test';
import { Effect } from 'effect';
import { ENTITY, pack, packTerms, storedQuery, workspace } from '../kit.ts';

const seed = pack('MY', 'Asia/Kuala_Lumpur', packTerms(3120, 'MANUAL_LABOUR'), {}, [], []);

it.live('a task marked as done with no day given was done today, and stays so', () =>
	Effect.gen(function* () {
		const t = yield* TestWorkspace;
		const admin = yield* t.as(t.admin);
		yield* admin.act({
			'obligation.create': [{ entity_id: ENTITY, title: 'Example', occurrence_key: 'example' }]
		});
		const task = storedQuery(t, { obligation: { limit: 1 } }).pipe(
			Effect.map(({ obligation }) => {
				const [row] = obligation.rows;
				assert.ok(row !== undefined);
				return row;
			})
		);
		assert.equal((yield* task).kind, 'DUTY');
		yield* admin.act({
			'obligation.update': [{ target: yield* task, set: { state: 'FULFILLED' } }]
		});
		const done = yield* task;
		assert.deepEqual([done.state, done.fulfilled_on], ['FULFILLED', '2026-08-20']);
		yield* Effect.flip(
			admin.act({ 'obligation.update': [{ target: done, set: { state: 'OPEN' } }] })
		);
	}).pipe(Effect.provide(workspace({ seed, now: '2026-08-20T02:00:00.000Z' })))
);
