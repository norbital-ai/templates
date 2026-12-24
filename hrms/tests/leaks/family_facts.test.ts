import assert from 'node:assert/strict';
import { it } from 'vitest';
import { real, world } from '../lives/world.ts';
import { A, WORKER, clocked, held, hire, id, law, lines, pay, peek, put, rostered } from './kit.ts';

// L4 (B5). A formula is handed the person's family as it stands now, whichever month it works out. Under a tax that
// reads the spouse and counts the children, a child born in April lowers the tax of every month closed before the
// birth. Each member's row holds from its first day to its last.
const SPOUSE = id();
const married = () => {
	const life = world(real);
	law(life, {
		statutory_contribution_catalog: {
			TAX: {
				employee_amount: `const family = ctx.subject.employment.family;
const spouse = family.some((one) => one.relation === 'SPOUSE' && one.has_income === false) ? 500 : 0;
const children = family.filter((one) => one.relation === 'CHILD').length * 200;
return Math.max(0, ctx.subtotals.ORDINARY_WAGES - spouse - children) * 0.1;`
			}
		}
	});
	hire(life);
	put(life, 'dependant', {
		id: SPOUSE,
		employee_id: WORKER,
		effective_range: { from: '2025-01-01', to: null },
		relation: 'SPOUSE',
		has_income: false
	});
	return {
		life,
		closed: ['2026-01', '2026-02', '2026-03'].flatMap((period) => pay(life, A, period))
	};
};

it('a tax that reads the family takes less from someone with a spouse to keep', () => {
	assert.deepEqual(lines(married().closed, 'TAX'), ['-250 TAX', '-250 TAX', '-250 TAX']);
});

it('L4: a child lowers the tax from the month of the birth, and of no month closed before it', () => {
	const { life } = married();
	put(life, 'dependant', {
		id: id(),
		employee_id: WORKER,
		effective_range: { from: '2026-04-02', to: null },
		relation: 'CHILD',
		born_on: '2026-04-02'
	});
	assert.deepEqual(lines(peek(life, A, '2026-04'), 'TAX'), ['-230 TAX']);
});

it('a spouse whose row ends counts to its last day, and one ended in a closed month is owed from there', () => {
	const { life } = married();
	const ended = (to: string) =>
		put(life, 'dependant', {
			...held(life, 'dependant', SPOUSE),
			effective_range: { from: '2025-01-01', to }
		});
	ended('2026-04-30');
	assert.deepEqual(lines(peek(life, A, '2026-04'), 'TAX'), ['-250 TAX']);
	ended('2026-02-28');
	assert.deepEqual(lines(peek(life, A, '2026-04'), 'TAX'), ['-300 TAX', '-50 TAX [for 2026-03]']);
});

it('a family change inside the month moves no line of a law that reads no family', () => {
	const paid = (from: string) => {
		const life = world(real);
		const own = hire(life, WORKER, { from: '2026-03-04' });
		rostered(life, own, '2026-03-04', '2026-03-31');
		// a long week either side of the change, and a day nobody came
		for (const day of ['2026-03-16', '2026-03-17', '2026-03-18', '2026-03-19', '2026-03-20'])
			clocked(life, own, day, 11, 3);
		clocked(life, own, '2026-03-21', 8);
		clocked(life, own, '2026-03-25', 0);
		put(life, 'dependant', {
			id: id(),
			employee_id: WORKER,
			effective_range: { from, to: from < '2026-04-01' ? '2026-03-26' : null },
			relation: 'PARENT'
		});
		return lines(pay(life, A, '2026-03'));
	};
	assert.ok(paid('2025-01-01').length > 2);
	assert.deepEqual(paid('2026-03-18'), paid('2025-01-01'));
	assert.deepEqual(paid('2026-04-01'), paid('2025-01-01'));
});
