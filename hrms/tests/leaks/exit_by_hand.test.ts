import assert from 'node:assert/strict';
import { it } from 'vitest';
import type { JsonObject } from '../../src/lib/foundation.ts';
import { RESIGNED } from '../kit.ts';
import { LAW, real, world } from '../lives/world.ts';
import { A, WORKER, byHand, held, hire, id, law, lines, pay, put, stint } from './kit.ts';

// What HR moved by hand is settled by the exit of the employment it was moved in: the last payslip pays the newest leave
// year that holds any, and a row dated before a first day is the earlier employment's only where there was one.
const LEAVE = 'ANNUAL_LEAVE';
const own = (days: number, from: string, set: Parameters<typeof hire>[2]) => {
	const life = world(real);
	law(life, {
		leave_catalog: {
			[LEAVE]: { lookup: { window: null, carry: null, entitlement: `return ${days};` } }
		}
	});
	hire(life, WORKER, { rate: 2600, ...set });
	const [balance] = life.rows.employee_balance ?? [];
	put(life, 'employee_balance', { ...balance, kept_from: from });
	return life;
};
const adjusted = (life: ReturnType<typeof own>, amount: number, on: string) =>
	byHand(life, WORKER, {
		account: 'leave',
		code: LEAVE,
		period: `${LAW}.Y.${on.slice(0, 4)}-01-01`,
		measure: 'entitled',
		amount,
		effective_on: on
	});

it.each(['2025-12-31', '2026-01-15'])(
	'a day given last year that does not carry is paid to someone who leaves before this year gives any: counted from %s',
	(from) => {
		const life = own(0, from, { to: '2026-01-28' });
		adjusted(life, 1, '2025-12-22');
		assert.deepEqual(lines(pay(life, A, '2026-01'), LEAVE), ['+100 ANNUAL_LEAVE']);
	}
);

it('a day taken off before a first day is this employment’s, or the earlier one’s where there was one', () => {
	const only = own(3, '2026-01-01', { from: '2026-04-01', to: '2026-06-25' });
	adjusted(only, -1, '2026-01-01');
	assert.deepEqual(lines(pay(only, A, '2026-06'), LEAVE), ['+200 ANNUAL_LEAVE']);

	const back = own(3, '2026-01-01', { from: '2026-01-05', to: '2026-02-28' });
	adjusted(back, -1, '2026-01-01');
	stint(back, WORKER, { from: '2026-04-01', to: '2026-06-25', rate: 2600 });
	assert.deepEqual(lines(pay(back, A, '2026-02'), LEAVE), ['+200 ANNUAL_LEAVE']);
	assert.deepEqual(lines(pay(back, A, '2026-06'), LEAVE), ['+300 ANNUAL_LEAVE']);
});

const REFUSED = { ...RESIGNED, encash_leave: false };
const DISMISSED = { ...RESIGNED, ground: 'MISCONDUCT_DISMISSAL' };
/** Hired in 2025 and left in January, with 3 days a year and what HR gave by hand; back twice in the same leave year. */
const returning = (
	[first, second]: readonly [first: JsonObject, second: JsonObject],
	given: number,
	taken: readonly string[] = []
) => {
	const life = own(3, '2026-01-01', { to: '2026-01-23' });
	const ended = (stood: string, ending: JsonObject) =>
		put(life, 'employment', { ...held(life, 'employment', stood), ending });
	const left = String(life.rows.employment?.[0]?.id);
	ended(left, first);
	adjusted(life, given, '2026-01-01');
	for (const day of taken)
		put(life, 'leave_catalog_entry', {
			id: id(),
			entity_id: held(life, 'employment', left).entity_id ?? null,
			employment_id: left,
			catalog_code: LEAVE,
			encashment: false,
			leave_catalog_entry_day: ['AM', 'PM'].map((part) => ({ id: id(), incurred_on: day, part }))
		});
	const paid = [lines(pay(life, A, '2026-01'), LEAVE)];
	ended(stint(life, WORKER, { from: '2026-02-02', to: '2026-02-27', rate: 2600 }), second);
	paid.push(lines(pay(life, A, '2026-02'), LEAVE));
	stint(life, WORKER, { from: '2026-03-02', to: '2026-03-31', rate: 2600 });
	paid.push(lines(pay(life, A, '2026-03'), LEAVE));
	return paid;
};
const TAKEN = ['2026-01-12', '2026-01-13', '2026-01-14', '2026-01-15'];

it.each([
	['paid out by the exit: gone', [RESIGNED, RESIGNED], 1, [], [400, 300, 300]],
	['not paid out: with who is back, once', [REFUSED, RESIGNED], 1, [], [0, 400, 300]],
	['a dismissal for misconduct pays none out either', [DISMISSED, RESIGNED], 1, [], [0, 400, 300]],
	['from one employment to the next until one pays', [REFUSED, REFUSED], 1, [], [0, 0, 400]],
	['as far as they are left', [REFUSED, RESIGNED], 2, TAKEN, [0, 400, 300]],
	['none is left', [REFUSED, RESIGNED], 1, TAKEN, [0, 300, 300]],
	['a day taken off gives none', [REFUSED, RESIGNED], -1, [], [0, 300, 300]]
] as const)(
	'days HR gave by hand in an employment that ended in the leave year someone is back in: %s',
	(_, endings, given, taken, expected) => {
		assert.deepEqual(
			returning(endings, given, taken),
			expected.map((amount) => (amount === 0 ? [] : [`+${amount} ANNUAL_LEAVE`]))
		);
	}
);
