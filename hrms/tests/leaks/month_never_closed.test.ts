import assert from 'node:assert/strict';
import { it } from 'vitest';
import { real, world } from '../lives/world.ts';
import { A, carried, hire, pay, peek } from './kit.ts';

// RFC 0013 8.2. A month still open before a run's own counts towards the year so far, and its own run pays it. The
// open months are worked out only after a pay group's last closed one, so a month left open between two closed ones
// drops out of the year, and the next draft refunds what the later month's tax took for it.
const life = () => {
	const made = world(real);
	hire(made);
	pay(made, A, '2026-01');
	return made;
};

it('months closed in order leave the next draft nothing to correct', () => {
	const made = life();
	pay(made, A, '2026-02');
	pay(made, A, '2026-03');
	assert.deepEqual(carried(peek(made, A, '2026-04')), []);
});

it.fails('8.2: a month left open between two closed ones still counts in the year so far', () => {
	const made = life();
	pay(made, A, '2026-03');
	assert.deepEqual(carried(peek(made, A, '2026-04')), []);
});
