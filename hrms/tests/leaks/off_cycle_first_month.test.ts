import assert from 'node:assert/strict';
import { it } from 'vitest';
import { real, world } from '../lives/world.ts';
import { A, entry, hire, lines, pay } from './kit.ts';

// L6. A run works out again the periods the company's on-cycle runs have closed. An off-cycle run closed for a month
// before the pay group's first on-cycle month is in none of them, so the entry it paid is priced again by that first
// month.
const paidEarly = () => {
	const life = world(real);
	const bonus = entry(life, 'adhoc_catalog_entry', hire(life), 'BONUS', 500, '2026-05-20');
	return {
		life,
		early: pay(life, A, '2026-05', { on: '2026-05-22', people: [], entries: [bonus] })
	};
};

it('an off-cycle run pays the entry it names', () => {
	assert.deepEqual(lines(paidEarly().early, 'BONUS'), ['+500 BONUS']);
});

it.fails(
	'L6: an entry paid off cycle before a pay group’s first month is not paid again by that month',
	() => {
		assert.deepEqual(lines(pay(paidEarly().life, A, '2026-06'), 'BONUS'), []);
	}
);
