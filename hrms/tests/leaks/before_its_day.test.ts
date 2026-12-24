// A fact is read from the day it is true as of, and a shift on the days it holds: a month that needs one on another day
// is not worked out, and says which. Nothing is read of it all the same.
import assert from 'node:assert/strict';
import { it } from 'vitest';
import { real, world, type World } from '../lives/world.ts';
import { WORK } from '../kit.ts';
import { A, held, hire, peek, put, rostered } from './kit.ts';

const refused = (change: (life: World) => void, why: RegExp) => {
	const life = world(real);
	rostered(life, hire(life), '2026-05-01', '2026-05-31');
	assert.equal(peek(life, A, '2026-05').length, 1);
	change(life);
	assert.throws(() => peek(life, A, '2026-05'), why);
};
const from = (model: string, row: string) => (life: World) =>
	put(life, model, { ...held(life, model, row), true_as_of: '2026-06-01' });

it('a pay group and a person are read from the day they are true as of', () => {
	refused(
		from('pay_group', A),
		/^InputMissing: pay_group .* is true as of 2026-06-01: 2026-05 is before it/
	);
	refused(
		(life) => from('employee_profile', String(life.rows.employee_profile?.at(-1)?.id))(life),
		/^InputMissing: employee_profile .* is true as of 2026-06-01/
	);
});

it('a shift is worked on the days it holds', () => {
	refused(
		(life) =>
			put(life, 'shift_definition', {
				...held(life, 'shift_definition', WORK),
				effective_range: { from: '2026-05-04', to: null }
			}),
		/ is worked on 2026-05-01, a day it does not hold/
	);
});
