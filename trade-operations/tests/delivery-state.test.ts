import { PlainDate } from '@norbital-ai/fuselage';
import { expect, it as test } from '@effect/vitest';
import { BigDecimal } from 'effect';
import { deliveryMoves, deliveryState, type DeliveryFacts } from '../src/lib/delivery-state.js';

const TODAY = PlainDate.make('2027-01-06');
const days = ['2027-01-05', '2027-01-06', '2027-01-07', null].map((on) =>
	on === null ? null : PlainDate.unsafe(on)
);
const whole = (value: number) => BigDecimal.fromNumberUnsafe(value);
/** Every combination of the facts a delivery's state is worked out from, of 10 ordered. */
const every = [0, 4, 10, 11].flatMap((shipped) =>
	[0, 3].flatMap((reserved) =>
		days.flatMap((date) =>
			[true, false].flatMap((held) =>
				[true, false].map((ended): DeliveryFacts => ({
					quantity: whole(10),
					shipped: whole(shipped),
					reserved: whole(reserved),
					date,
					held,
					ended
				}))
			)
		)
	)
);

test('every delivery is in exactly one state, and every state can be reached', () => {
	const reached = new Set(every.map((facts) => deliveryState(facts, TODAY)));
	expect([...reached].sort()).toEqual(Object.keys(deliveryMoves).sort());
});

test('what has left stays shipped, what ended wants nothing, and a date that has passed keeps nothing', () => {
	for (const facts of every) {
		const state = deliveryState(facts, TODAY);
		const passed = facts.date !== null && facts.date < TODAY;
		expect(state === 'shipped').toBe(Number(BigDecimal.format(facts.shipped)) >= 10);
		if (state === 'shipped') continue;
		expect(state === 'cancelled').toBe(facts.ended);
		if (facts.ended) continue;
		expect(state === 'passed').toBe(passed);
		if (passed) continue;
		// an approval holds it as it stands: nothing is started from it
		expect(state === 'waiting').toBe(facts.held);
		if (facts.held) continue;
		expect(state === 'reserved').toBe(facts.date !== null && BigDecimal.isPositive(facts.reserved));
	}
});

test('goods are reserved or given only to a delivery still to come, and let go only where some are kept', () => {
	for (const [state, moves] of Object.entries(deliveryMoves)) {
		const open = state === 'open' || state === 'reserved';
		expect(moves.includes('reserve'), state).toBe(open);
		expect(moves.includes('receive'), state).toBe(open);
		expect(moves.includes('release'), state).toBe(state === 'reserved');
		expect(moves.includes('give'), state).toBe(state === 'reserved');
	}
});
