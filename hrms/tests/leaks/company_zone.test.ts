import assert from 'node:assert/strict';
import { it } from 'vitest';
import { real, world } from '../lives/world.ts';
import { A, WORKER, held, hire, lines, peek, put, rostered } from './kit.ts';

// L13 (B9). The roster, the kiosk and the late notice place a clock time in the company's zone; payroll places it in
// the law's. Where the two differ, a shift clocked in full in the company's zone reads as an hour short every day.
const docked = (zone: string) => {
	const life = world(real);
	const [jurisdiction] = life.rows.jurisdiction ?? [];
	assert.ok(jurisdiction !== undefined);
	put(life, 'jurisdiction', { ...jurisdiction, timezone: zone });
	// the company keeps Asia/Kuala_Lumpur, and its shifts of 08:00 to 16:00 are clocked in full there
	rostered(life, hire(life), '2026-05-01', '2026-05-31');
	put(life, 'employee_profile', {
		...held(life, 'employee_profile', WORKER),
		dock_undertime: true
	});
	return lines(peek(life, A, '2026-05'), 'UNDERTIME');
};

it('a shift clocked in full docks nothing', () => {
	assert.deepEqual(docked('Asia/Kuala_Lumpur'), []);
});

it.fails('L13: payroll places a clock time in the company’s own zone, as the roster does', () => {
	assert.deepEqual(docked('Asia/Jakarta'), []);
});
