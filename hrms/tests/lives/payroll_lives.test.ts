import assert from 'node:assert/strict';
import { it } from 'vitest';
import { live, shortest } from './life.ts';
import { real } from './world.ts';

// A failure prints its seed and the few things that still make it go wrong: HR_SEED=<n> lives that one again, and
// HR_LIVES=<n> lives more of them.
const first = Number(process.env.HR_SEED ?? Math.floor(Math.random() * 1e9));
const lives = process.env.HR_SEED === undefined ? Number(process.env.HR_LIVES ?? 40) : 1;

it('after any life, every closed month was paid what it should have been', () => {
	for (let n = 0; n < lives; n++) {
		const life = live(first + n, real, (first + n) % 20 !== 19);
		if (life.fault !== undefined) assert.fail(shortest(life, real));
	}
});
