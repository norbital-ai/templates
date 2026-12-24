import assert from 'node:assert/strict';
import { it } from 'vitest';
import { real, world } from '../lives/world.ts';
import { A, WORKER, carried, hire, law, lines, pay, stint } from './kit.ts';

// An exit's leave is settled from what its own stint was granted and took. Someone back in a later month of the same
// calendar leave year is granted that year's leave anew: none of it is paid out for the exit before.
const LEAVE = 'ANNUAL_LEAVE';

it('a rehire’s own leave is not paid out for the exit before it', () => {
	const life = world(real);
	law(life, {
		leave_catalog: {
			[LEAVE]: {
				lookup: {
					window: null,
					carry: null,
					entitlement:
						"return get(ctx.subject.employment, 'effective_range.from') < '2026-04-01' ? 8 : 2;"
				}
			}
		}
	});
	hire(life, WORKER, { to: '2026-03-31', rate: 2600 });
	assert.deepEqual(lines(pay(life, A, '2026-03'), LEAVE), ['+800 ANNUAL_LEAVE']);
	stint(life, WORKER, { from: '2026-04-02', to: '2026-05-31', rate: 2600 });
	assert.deepEqual(carried(pay(life, A, '2026-04')), []);
	assert.deepEqual(lines(pay(life, A, '2026-05'), LEAVE), ['+200 ANNUAL_LEAVE']);
});
