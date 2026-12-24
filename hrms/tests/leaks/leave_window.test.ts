import assert from 'node:assert/strict';
import { it } from 'vitest';
import { real, world } from '../lives/world.ts';
import { A, WORKER, hire, id, law, lines, pay, put } from './kit.ts';

// The window a leave day is of is the law's to say. A change of law dated in the past that moves a row's window moves
// the days taken under it, and the exit a closed month settled is worked out on the window the law now gives it.
const LEAVE = 'ANNUAL_LEAVE';

it('a leave year moved after an exit was settled reaches the closed month that settled it', () => {
	const life = world(real);
	// thirteen days a calendar year
	law(life, {
		leave_catalog: { [LEAVE]: { lookup: { window: null, carry: null, entitlement: 'return 13;' } } }
	});
	const own = hire(life, WORKER, { to: '2026-03-31', rate: 2600 });
	put(life, 'leave_catalog_entry', {
		id: id(),
		employment_id: own,
		catalog_code: LEAVE,
		encashment: false,
		leave_catalog_entry_day: ['2025-12-15', '2025-12-16'].flatMap((incurred_on) =>
			['AM', 'PM'].map((part) => ({ id: id(), incurred_on, part }))
		)
	});
	pay(life, A, '2026-01');
	pay(life, A, '2026-02');
	// the two were taken in the year before
	assert.deepEqual(lines(pay(life, A, '2026-03'), LEAVE), ['+1300 ANNUAL_LEAVE']);
	// the leave year ran from April all along: the two are of the year the exit settled
	law(
		life,
		{ leave_catalog: { [LEAVE]: { lookup: { fiscal_year_start_month: 4 } } } },
		'2025-04-01'
	);
	assert.deepEqual(lines(pay(life, A, '2026-04'), LEAVE), ['-200 ANNUAL_LEAVE [for 2026-03]']);
});
