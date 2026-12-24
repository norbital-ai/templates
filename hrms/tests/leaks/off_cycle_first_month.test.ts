import assert from 'node:assert/strict';
import { it } from 'vitest';
import { addDays, real, world } from '../lives/world.ts';
import { A, WORKER, carried, entry, hire, id, law, lines, pay, put } from './kit.ts';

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

it('L6: an entry paid off cycle before a pay group’s first month is not paid again by that month', () => {
	assert.deepEqual(lines(pay(paidEarly().life, A, '2026-06'), 'BONUS'), []);
});

it('two runs paid off cycle before the first month leave it nothing to correct', () => {
	const life = world(real);
	// charged on what a run hands over, bonuses included
	law(life, {
		statutory_contribution_catalog: {
			HANDED_OVER: { employee_amount: 'return ctx.subtotals.ADDITIONAL_WAGES * ctx.lookup.rate;' }
		}
	});
	const own = hire(life);
	for (const on of ['2026-05-20', '2026-05-21'])
		pay(life, A, '2026-05', {
			on,
			people: [],
			entries: [entry(life, 'adhoc_catalog_entry', own, 'BONUS', 500, on)]
		});
	assert.deepEqual(carried(pay(life, A, '2026-06')), []);
});

it('leave without pay of a month only an off-cycle run was made for is not taken off the next one', () => {
	const life = world(real);
	const own = hire(life);
	const days = Array.from({ length: 31 }, (_, n) => addDays('2026-05-01', n));
	put(life, 'leave_catalog_entry', {
		id: id(),
		entity_id: life.rows.employment?.[0]?.entity_id ?? null,
		employment_id: own,
		catalog_code: 'NPL',
		encashment: false,
		leave_catalog_entry_day: days
			.filter((day) => ![0, 6].includes(new Date(`${day}T00:00:00Z`).getUTCDay()))
			.flatMap((day) => ['AM', 'PM'].map((part) => ({ id: id(), incurred_on: day, part })))
	});
	pay(life, A, '2026-05', { on: '2026-05-22', people: [WORKER], entries: [] });
	assert.deepEqual(lines(pay(life, A, '2026-06'), 'NPL'), []);
});
