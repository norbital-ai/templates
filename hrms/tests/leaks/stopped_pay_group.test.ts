import assert from 'node:assert/strict';
import { it } from '@effect/vitest';
import { TestWorkspace } from '@norbital-ai/fuselage-cli/test';
import { Effect } from 'effect';
import { real, world } from '../lives/world.ts';
import { PAY_GROUP, stintOver, uuid, withSecond, workspace } from '../kit.ts';
import {
	carriedFor,
	overtimeKeyed,
	pay as closes,
	rostered as onRoster,
	run,
	settled
} from '../pay_kit.ts';
import { A, B, OTHER, WORKER, agree, clocked, hire, lines, pay, peek, rostered } from './kit.ts';

// L5 (B2). Someone who has left is put right by the next run of the pay group that paid them last. Once that group has
// stopped running, its people moved to another, no regular run carries what a closed month still owes the leaver.
const stopped = () => {
	const life = world(real);
	const left = hire(life, WORKER, { to: '2026-05-31' });
	rostered(life, left, '2026-05-01', '2026-05-31');
	agree(life, hire(life, OTHER), '2026-07-01', { pay_group_id: B });
	pay(life, A, '2026-05');
	pay(life, A, '2026-06');
	pay(life, B, '2026-07');
	// overtime found after the month was closed is keyed on its own roster day
	clocked(life, left, '2026-05-27', 10, 2);
	return life;
};
const theirs = (slips: ReturnType<typeof peek>) =>
	lines(
		slips.filter((slip) => slip.employee_id === WORKER),
		'OVERTIME'
	);

it('a leaver is put right by the next run of the pay group that paid them last', () => {
	assert.deepEqual(theirs(peek(stopped(), A, '2026-07')), ['+51.94 OVERTIME [for 2026-05]']);
});

it('L5: a leaver whose pay group has stopped is put right by the company’s next on-cycle run', () => {
	assert.deepEqual(theirs(peek(stopped(), B, '2026-08')), ['+51.94 OVERTIME [for 2026-05]']);
});

// a draft of another pay group has to read someone none of its terms name, once their group runs no more
const OTHER_GROUP = uuid(951);
const alone = stintOver(onRoster(['2026-01']), '2025-01-01', '2026-01-31');
const both = withSecond(alone);
const [, second] = both.employment ?? [];
const leaver = {
	...both,
	employment: [
		...(alone.employment ?? []),
		{ ...second, effective_range: { from: '2025-01-01', to: null }, ending: null }
	],
	pay_group: (both.pay_group ?? []).flatMap((row) => [
		row,
		{ ...row, id: OTHER_GROUP, name: 'Other' }
	]),
	contract_terms: (both.contract_terms ?? []).map((row) =>
		row.employment_id === second?.id ? { ...row, pay_group_id: OTHER_GROUP } : row
	)
};
it.live('L5: the workspace reads such a leaver into the draft that puts them right', () =>
	Effect.gen(function* () {
		const t = yield* TestWorkspace;
		yield* closes(t, '2026-01', PAY_GROUP);
		yield* run(t, '2026-02', OTHER_GROUP);
		yield* overtimeKeyed(t, '2026-01-13');
		yield* settled(t);
		const carried = yield* carriedFor(t, '2026-02', '2026-01', uuid(4));
		assert.ok((carried['OVERTIME/EMPLOYEE'] ?? 0) > 0, JSON.stringify(carried));
	}).pipe(Effect.provide(workspace({ seed: leaver, now: '2026-02-05T02:00:00.000Z' })))
);
