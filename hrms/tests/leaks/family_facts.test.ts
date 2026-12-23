import assert from 'node:assert/strict';
import { it } from 'vitest';
import { real, world } from '../lives/world.ts';
import { A, WORKER, hire, id, law, lines, pay, peek, put } from './kit.ts';

// L4 (B5). A formula is handed the person's family as it stands now, whichever month it works out. Under a tax that
// reads the spouse and counts the children, a child born in April lowers the tax of every month closed before the
// birth. A child has its day; a spouse row has none yet, so only the child's month can be asserted.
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
	put(life, 'dependant', { id: id(), employee_id: WORKER, relation: 'SPOUSE', has_income: false });
	return {
		life,
		closed: ['2026-01', '2026-02', '2026-03'].flatMap((period) => pay(life, A, period))
	};
};

it('a tax that reads the family takes less from someone with a spouse to keep', () => {
	assert.deepEqual(lines(married().closed, 'TAX'), ['-250 TAX', '-250 TAX', '-250 TAX']);
});

it.fails(
	'L4: a child lowers the tax from the month of the birth, and of no month closed before it',
	() => {
		const { life } = married();
		put(life, 'dependant', {
			id: id(),
			employee_id: WORKER,
			relation: 'CHILD',
			born_on: '2026-04-02'
		});
		assert.deepEqual(lines(peek(life, A, '2026-04'), 'TAX'), ['-230 TAX']);
	}
);
