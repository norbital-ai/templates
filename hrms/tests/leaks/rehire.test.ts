import assert from 'node:assert/strict';
import { it } from 'vitest';
import { real, world } from '../lives/world.ts';
import { A, SISTER_GROUP, WORKER, carried, hire, lines, pay, peek, posted, stint } from './kit.ts';

// L3 (B1). An exit is what the stint records, never worked out from the person's other stints: one that starts later,
// the next day or years after, under the same law or another company's, undoes nothing, and no run takes back the leave
// the last payslip paid out.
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
	for (const [from, when] of [
		['2026-04-01', 'the next day'],
		['2026-09-01', 'months later'],
		['2029-09-01', 'years later']
	] as const)
		it(`L3: a rehire by ${where} ${when} leaves an earlier termination’s leave payout alone`, () => {
			const { life } = left();
			stint(life, WORKER, { from, group });
			assert.deepEqual(carried(peek(life, group, from.slice(0, 7))), []);
		});
