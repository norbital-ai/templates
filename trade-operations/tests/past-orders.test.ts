import { PlainDate } from '@norbital-ai/fuselage';
import { expect, it as test } from '@effect/vitest';
import { BigDecimal } from 'effect';
import {
	lastMovedOn,
	outcomeOf,
	plannedByDay,
	type PastLine,
	type Planned
} from '../src/lib/past-orders.js';
import { project, type OpenLine } from '../src/lib/projection.js';
import { formatQty } from '../src/lib/quantities.js';

test('a past line is fulfilled, part fulfilled, not fulfilled, or closed before it was', () => {
	const told = (quantity: string, shipped_quantity: string | null, line_closed = false) =>
		outcomeOf({ quantity, shipped_quantity, line_closed });
	expect([
		told('60', '60'),
		told('60', '61'),
		// Kingdee closes a line once all of it has moved
		told('60', '60', true),
		told('60', '20'),
		told('60', null),
		told('60', '20', true),
		told('0', '0')
	]).toEqual(['fulfilled', 'fulfilled', 'fulfilled', 'part', 'none', 'closed', 'none']);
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

const TODAY = PlainDate.make('2027-01-06');
test('one axis: a past day holds what was planned for it and whether it was done, a later day what the projection counts', () => {
	const past = (
		direction: 'sales' | 'purchasing',
		due: string,
		quantity: string,
		over: Partial<PastLine> = {}
	): Omit<PastLine, 'product'> => ({
		unit: 'kg',
		quantity,
		shipped_quantity: null,
		line_closed: false,
		order: { direction, estimated_delivery_date: PlainDate.unsafe(due) },
		group: null,
		...over
	});
	const open = (
		orderNumber: string,
		direction: OpenLine['direction'],
		openQty: string,
		date: string | null,
		reserved = '0'
	): OpenLine => ({
		lineId: orderNumber,
		line: null,
		orderId: null,
		orderNumber,
		direction,
		linked: true,
		ownerId: null,
		ownerName: null,
		batchLabel: '',
		date: date === null ? null : PlainDate.unsafe(date),
		openQty,
		reserved,
		unit: 'kg',
		createdAt: '2027-01-04T00:00:00Z',
		regionKey: 'group:SH',
		unaudited: false,
		held: false
	});
	const projection = project({
		today: TODAY,
		stock: new Map([['group:SH', BigDecimal.fromStringUnsafe('100')]]),
		unit: 'kg',
		lines: [
			open('undated', 'sales', '5', null),
			open('reserved', 'sales', '60', '2027-01-20', '60'),
			open('bought', 'purchasing', '150', '2027-01-20'),
			// its date has passed: the projection does not count it, its own day tells it
			open('late', 'sales', '7', '2027-01-04')
		]
	});
	const days = plannedByDay(
		projection,
		[
			past('sales', '2027-01-04', '30', { shipped_quantity: '30' }),
			past('sales', '2027-01-04', '7'),
			past('purchasing', '2027-01-05', '20', { shipped_quantity: '20' }),
			// a batch's own day, not its order's
			past('sales', '2027-01-01', '9', {
				group: { estimated_delivery_date: PlainDate.unsafe('2027-01-05') },
				shipped_quantity: '4',
				line_closed: true
			})
		],
		'kg'
	);
	const told = (planned: Planned | undefined) =>
		planned ? `${formatQty(planned.quantity)} ${planned.state}` : null;
	expect(
		[...days]
			.sort(([a], [b]) => a.localeCompare(b))
			.map(([day, plan]) => [day, told(plan.out), told(plan.in)])
	).toEqual([
		['2027-01-04', '37 missed', null],
		// closed is not done: 5 of the 9 never left
		['2027-01-05', '9 closed', '20 done'],
		['2027-01-06', '5 planned', null],
		['2027-01-20', '60 planned', '150 planned']
	]);
});
