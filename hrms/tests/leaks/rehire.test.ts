import assert from 'node:assert/strict';
import { it } from 'vitest';
import { real, world } from '../lives/world.ts';
import { A, SISTER_GROUP, WORKER, carried, hire, lines, pay, peek, posted, stint } from './kit.ts';

// L3 (B1). Whether a stint ended in an exit is worked out from the person's other stints: one that starts later under
// the same law, however long after, undoes the exit, and the next run takes back the leave the last payslip paid out.
const left = () => {
	const life = world(real);
	hire(life, WORKER, { to: '2026-03-31', rate: 2600 });
	posted(life, WORKER, {
		account: 'leave',
		code: 'ANNUAL_LEAVE',
		period: 'ZX.S.2026-01-01',
		measure: 'entitled',
		amount: 8
	});
	return { life, last: pay(life, A, '2026-03') };
};

it('a last payslip pays out the leave that is left', () => {
	assert.deepEqual(lines(left().last, 'ANNUAL_LEAVE'), ['+800 ANNUAL_LEAVE']);
});

for (const [group, where] of [
	[A, 'the same company'],
	[SISTER_GROUP, 'a sister company']
] as const)
	it.fails(`L3: a rehire by ${where} leaves an earlier termination’s leave payout alone`, () => {
		const { life } = left();
		stint(life, WORKER, { from: '2026-09-01', group });
		assert.deepEqual(carried(peek(life, A, '2026-09')), []);
	});
