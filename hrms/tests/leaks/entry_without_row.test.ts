import assert from 'node:assert/strict';
import { it } from 'vitest';
import { real, world } from '../lives/world.ts';
import { B, WORKER, entry, hire, law, lines, peek } from './kit.ts';

// L11 (B8). An entry names its catalogue row by code and is priced under the law of the month that pays it. Group B's
// June attends from 21 May, so a bonus dated 25 May is June's to pay. A law change from 1 June that takes the row away
// passes its check, the entry being dated before it: June's run stops and says which entry names the row. The other
// half, an entry on a row that does not apply to the person, is a save's to refuse: `refused_at_save.test.ts`.
const bonus = () => {
	const life = world(real);
	entry(life, 'adhoc_catalog_entry', hire(life, WORKER, { group: B }), 'BONUS', 500, '2026-05-25');
	return life;
};

it('an entry dated after the cutoff is paid by the next month', () => {
	assert.deepEqual(lines(peek(bonus(), B, '2026-06'), 'BONUS'), ['+500 BONUS']);
});

it('L11: a run that finds no catalogue row for an entry stops and names it', () => {
	const life = bonus();
	law(life, { adhoc_catalog: { BONUS: null } }, '2026-06-01');
	assert.throws(
		() => peek(life, B, '2026-06'),
		/BONUS: the entry dated 2026-05-25 names a row that is not in the law in force on 2026-06-25\./
	);
});
