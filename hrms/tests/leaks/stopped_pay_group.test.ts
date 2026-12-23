import assert from 'node:assert/strict';
import { it } from 'vitest';
import { real, world } from '../lives/world.ts';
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

it.fails(
	'L5: a leaver whose pay group has stopped is put right by the company’s next on-cycle run',
	() => {
		assert.deepEqual(theirs(peek(stopped(), B, '2026-08')), ['+51.94 OVERTIME [for 2026-05]']);
	}
);
