import { PlainDate } from '@norbital-ai/fuselage';
import { expect, it as test } from '@effect/vitest';
import { BigDecimal } from 'effect';
import { boardDays, sumDay, type BoardItem } from '../src/lib/delivery-board.js';
import { risksOf } from '../src/lib/delivery-risks.js';
import type { PastLine } from '../src/lib/past-orders.js';
import { leftBy, project, type OpenLine } from '../src/lib/projection.js';
import { formatQty } from '../src/lib/quantities.js';
import { fixtureId } from './test-runtime.js';

const TODAY = PlainDate.make('2027-01-06');
const open = (
	orderNumber: string,
	direction: OpenLine['direction'],
	openQty: string,
	date: string | null,
	over: Partial<OpenLine> = {}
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
	reserved: '0',
	unit: 'kg',
	createdAt: '2027-01-04T00:00:00Z',
	regionKey: 'group:SH',
	unaudited: false,
	held: false,
	...over
});
const past = (
	number: string,
	direction: 'sales' | 'purchasing',
	due: string,
	quantity: string,
	over: Partial<PastLine> = {}
): PastLine => ({
	id: fixtureId('order_lines', number),
	product: fixtureId('products', 'resin'),
	unit: 'kg',
	quantity,
	shipped_quantity: null,
	line_closed: false,
	order: {
		id: fixtureId('orders', number),
		number,
		direction,
		active: true,
		estimated_delivery_date: PlainDate.unsafe(due)
	},
	group: null,
	...over
});
const told = (items: readonly BoardItem[] = []) =>
	items.map(
		({ orderNumber, side, quantity, state }) =>
			`${orderNumber} ${side === 'out' ? '-' : '+'}${quantity ? formatQty(quantity) : '?'} ${state}`
	);

const lines = [
	open('late', 'sales', '7', '2027-01-04'),
	open('undated', 'sales', '5', null),
	open('bought-late', 'purchasing', '9', '2027-01-02'),
	open('kept', 'sales', '60', '2027-01-20', { reserved: '60' }),
	open('too-much', 'sales', '500', '2027-01-20'),
	open('waiting', 'sales', '1', '2027-01-21', { unaudited: true }),
	open('bought', 'purchasing', '150', '2027-01-20')
];
const projection = project({
	today: TODAY,
	stock: new Map([['group:SH', BigDecimal.fromStringUnsafe('100')]]),
	unit: 'kg',
	lines
});
const risks = new Map(
	risksOf({
		products: [{ $id: 'resin', product: 'Resin', code: '01', projection }],
		unplaced: []
	}).map((risk) => [risk.$id, risk])
);
const days = boardDays(
	projection,
	[
		past('done', 'sales', '2027-01-04', '30', { shipped_quantity: '30' }),
		past('late', 'sales', '2027-01-04', '7'),
		past('came', 'purchasing', '2027-01-05', '20', { shipped_quantity: '20' }),
		// a batch's own day, not its order's; closed is not done: 5 of the 9 never left
		past('dropped', 'sales', '2027-01-01', '9', {
			group: { estimated_delivery_date: PlainDate.unsafe('2027-01-05') },
			shipped_quantity: '4',
			line_closed: true
		})
	],
	risks,
	'kg',
	TODAY
);

test('every order stands on its own day, past or ahead, with what came of it or what may go wrong', () => {
	expect(
		[...days].sort(([a], [b]) => a.localeCompare(b)).map(([day, items]) => [day, told(items)])
	).toEqual([
		['2027-01-02', ['bought-late +9 late']],
		['2027-01-04', ['done -30 done', 'late -7 late']],
		['2027-01-05', ['came +20 done', 'dropped -9 closed']],
		// an order that names no day counts today
		['2027-01-06', ['undated -5 incomplete']],
		// a delivery takes from the balance on its day only what was not reserved for it
		['2027-01-20', ['kept -0 planned', 'too-much -500 short', 'bought +150 planned']],
		['2027-01-21', ['waiting -1 short']]
	]);
	// every open order once, and marked wherever it is at risk
	const shown = [...days.values()]
		.flat()
		.filter(({ id }) => lines.some((line) => line.lineId === id));
	expect(
		shown
			.map(({ orderNumber }) => orderNumber)
			.filter((name) => name !== 'late')
			.sort()
	).toEqual(lines.flatMap(({ lineId }) => (lineId === 'late' ? [] : [lineId])).sort());
	for (const item of shown)
		expect(item.state === 'planned', item.orderNumber).toBe(!risks.has(item.id));
});

test('a day sums to its orders, what goes out and comes in, and how the worst of them stands', () => {
	const sum = (day: string) => {
		const of = sumDay(days.get(PlainDate.unsafe(day)));
		return of && [of.orders, formatQty(of.out), formatQty(of.in), of.state];
	};
	expect(sum('2027-01-04')).toEqual([2, '37', '0', 'late']);
	expect(sum('2027-01-05')).toEqual([2, '9', '20', 'closed']);
	expect(sum('2027-01-20')).toEqual([3, '500', '150', 'short']);
	expect(sum('2027-01-07')).toBeNull();
	// one order with the product on two lines is one order
	const [line] = days.get(PlainDate.unsafe('2027-01-21')) ?? [];
	expect(line && sumDay([line, { ...line, id: 'second' }])).toMatchObject({ orders: 1 });
});

test('from today on, each day leaves what the day before left, less what goes out, plus what comes in', () => {
	// today starts from the stock that is not reserved
	let left = BigDecimal.subtract(projection.stock, projection.reserved);
	expect(projection.steps.length).toBeGreaterThan(2);
	for (const { day } of projection.steps) {
		const of = sumDay(days.get(day));
		if (of) left = BigDecimal.sum(BigDecimal.subtract(left, of.out), of.in);
		const step = leftBy(projection, day);
		expect(step && formatQty(left), day).toBe(step && formatQty(step));
	}
});
