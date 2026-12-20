import { PlainDate } from '@norbital-ai/fuselage';
import { expect, it as test } from '@effect/vitest';
import { lastMovedOn, outcomeOf } from '../src/lib/past-orders.js';
import { fixtureId } from './test-runtime.js';

const TODAY = PlainDate.make('2027-01-06');
test('a past line is fulfilled, part fulfilled, not fulfilled, or closed before it was', () => {
	const told = (
		quantity: string,
		shipped_quantity: string | null,
		line_closed = false,
		active = true
	) =>
		outcomeOf(
			{
				quantity,
				shipped_quantity,
				line_closed,
				order: {
					id: fixtureId('orders', '0'),
					number: 'SO-1',
					direction: 'sales',
					active,
					estimated_delivery_date: PlainDate.unsafe('2027-01-04')
				},
				group: null
			},
			TODAY
		);
	expect([
		told('60', '60'),
		told('60', '61'),
		// Kingdee closes a line once all of it has moved
		told('60', '60', true),
		told('60', '20'),
		told('60', null),
		told('60', '20', true),
		// its order was closed, and the line with it
		told('60', null, false, false),
		told('0', '0')
	]).toEqual(['fulfilled', 'fulfilled', 'fulfilled', 'part', 'none', 'closed', 'closed', 'none']);
});

test('a line moved on the last day one of its delivery orders did, and a return does not count', () => {
	const delivery = (issued_on: string, ...items: readonly (readonly [string, string])[]) => ({
		issued_on: PlainDate.unsafe(issued_on),
		items: items.map(([order_line_id, quantity]) => ({
			order_line_id,
			quantity,
			product_name: 'Resin A',
			unit: 'kg'
		}))
	});
	const moved = lastMovedOn([
		delivery('2026-10-05', ['a', '20'], ['b', '5']),
		delivery('2026-10-07', ['a', '40']),
		delivery('2026-10-06', ['a', '1']),
		delivery('2026-10-09', ['b', '-5'])
	]);
	expect([...moved]).toEqual([
		['a', '2026-10-07'],
		['b', '2026-10-05']
	]);
});
