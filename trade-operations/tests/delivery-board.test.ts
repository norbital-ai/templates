import { PlainDate } from '@norbital-ai/fuselage';
import { expect, it, it as test } from '@effect/vitest';
import { Arbitrary, BigDecimal, Schema } from 'effect';
import {
	balanceOn,
	boardDays,
	changeOn,
	dayFigures,
	rowDays,
	sumDay,
	type BoardItem,
	type Books
} from '../src/lib/delivery-board.js';
import { risksOf } from '../src/lib/delivery-risks.js';
import type { PastLine } from '../src/lib/past-orders.js';
import { project, type OpenLine } from '../src/lib/projection.js';
import { addDays, formatQty } from '../src/lib/quantities.js';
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
		// an order whose day passed while it was still open stays there, red: it is never carried forward to today
		['2027-01-02', ['bought-late +9 late']],
		['2027-01-04', ['done -30 done', 'late -7 late']],
		['2027-01-05', ['came +20 done', 'dropped -9 closed']],
		// only an order that names no day counts today
		['2027-01-06', ['undated -5 incomplete']],
		// a delivery takes from the balance on its day only what was not reserved for it
		['2027-01-20', ['kept -0 planned', 'too-much -500 short', 'bought +150 planned']],
		['2027-01-21', ['waiting -1 short']]
	]);
	// every open order once, on its own day, and marked wherever it is at risk
	const open = new Set(lines.map(({ lineId }) => lineId));
	const shown = [...days].flatMap(([, items]) => items.filter(({ id }) => open.has(id)));
	expect(shown.map(({ orderNumber }) => orderNumber).sort()).toEqual([...open].sort());
	for (const item of shown)
		expect(item.state === 'planned', item.orderNumber).toBe(!risks.has(item.id));
});

test('a day sums to its orders and how the worst of them stands', () => {
	const sum = (day: string) => {
		const of = sumDay(days.get(PlainDate.unsafe(day)));
		return of && [of.orders, of.state];
	};
	expect(sum('2027-01-04')).toEqual([2, 'late']);
	expect(sum('2027-01-05')).toEqual([2, 'closed']);
	expect(sum('2027-01-20')).toEqual([3, 'short']);
	expect(sum('2027-01-07')).toBeNull();
	// one order with the product on two lines is one order
	const [line] = days.get(PlainDate.unsafe('2027-01-21')) ?? [];
	expect(line && sumDay([line, { ...line, id: 'second' }])).toMatchObject({ orders: 1 });
});

const closing = (on_date: string, closing_on_hand: string) => ({
	region_key: 'group:SH',
	on_date: PlainDate.unsafe(on_date),
	closing_on_hand,
	unit: 'kg'
});
// Kingdee's books: 150 at the start, 30 went out on the 4th and 20 came in on the 5th; 40 more left today, so 100 now
const books: Books = {
	projection,
	history: [
		closing('2027-01-01', '150'),
		closing('2027-01-04', '120'),
		closing('2027-01-05', '140')
	],
	unit: 'kg',
	knownThrough: PlainDate.unsafe('2027-01-05')
};
const shown = (value: BigDecimal.BigDecimal | null) => value && formatQty(value);

test('every day, past or ahead, leaves what the day before left, changed by what the day moved', () => {
	const span = Array.from({ length: 24 }, (_, index) =>
		addDays(PlainDate.unsafe('2027-01-02'), index)
	);
	for (const day of span) {
		const before = balanceOn(books, TODAY, addDays(day, -1));
		const change = changeOn(books, TODAY, day);
		expect(before && change && shown(BigDecimal.sum(before, change)), day).toBe(
			shown(balanceOn(books, TODAY, day))
		);
	}
	// before today the change is what Kingdee moved
	expect(
		['2027-01-04', '2027-01-05'].map((day) => shown(changeOn(books, TODAY, PlainDate.unsafe(day))))
	).toEqual(['-30', '20']);
});

test('after today, what a day changes is what its orders move', () => {
	expect(projection.steps.length).toBeGreaterThan(2);
	for (const { day } of projection.steps.filter((step) => step.day > TODAY)) {
		const moved = (days.get(day) ?? []).reduce(
			(sum, { side, quantity }) =>
				quantity === null
					? sum
					: side === 'in'
						? BigDecimal.sum(sum, quantity)
						: BigDecimal.subtract(sum, quantity),
			BigDecimal.fromBigInt(0n)
		);
		expect(shown(changeOn(books, TODAY, day)), day).toBe(shown(moved));
	}
});

test("a day's figures add up: today sets aside what is reserved, and what left since yesterday has gone out", () => {
	const today = dayFigures(books, TODAY, TODAY);
	expect(today.kind).toBe('today');
	if (today.kind !== 'today') return;
	// yesterday ended with 140; 40 left since, the undated 5 go today, and 60 are kept for the 20th
	expect([today.before, today.reserved, today.out, today.in, today.after].map(shown)).toEqual([
		'140',
		'60',
		'45',
		'0',
		'35'
	]);
	const past = dayFigures(books, TODAY, PlainDate.unsafe('2027-01-04'));
	expect(past.kind === 'past' && [past.before, past.change, past.after].map(shown)).toEqual([
		'150',
		'-30',
		'120'
	]);
	const ahead = dayFigures(books, TODAY, PlainDate.unsafe('2027-01-20'));
	expect(
		ahead.kind === 'ahead' && [ahead.before, ahead.out, ahead.in, ahead.after].map(shown)
	).toEqual(['35', '500', '150', '-315']);
});

test('a kept day with no record held nothing; before the books were kept nothing is known', () => {
	const none: Books = { ...books, history: [] };
	expect(shown(balanceOn(none, TODAY, PlainDate.unsafe('2027-01-03')))).toBe('0');
	expect(balanceOn(none, TODAY, PlainDate.unsafe('2026-09-01'))).toBeNull();
	// a day the books were not read through yet
	expect(
		balanceOn(
			{ ...books, knownThrough: PlainDate.unsafe('2027-01-03') },
			TODAY,
			PlainDate.unsafe('2027-01-05')
		)
	).toBeNull();
});

// The board reads every cell from one sweep of its row; a day at a time, `balanceOn` and `changeOn` say the same.
const between = (minimum: number, maximum: number) =>
	Arbitrary.schema(Schema.Int.check(Schema.isBetween({ minimum, maximum })));
const START = PlainDate.make('2026-10-01');
const historyRow = Arbitrary.map(
	Arbitrary.all({
		region: Arbitrary.schema(Schema.Literals(['group:SH', 'group:TJ'])),
		day: between(0, 80),
		closing: between(0, 900),
		unit: Arbitrary.schema(Schema.Literals(['kg', 'kg', 'MT', 'box']))
	}),
	({ region, day, closing, unit }) => ({
		region_key: region,
		on_date: addDays(START, day),
		closing_on_hand: String(closing),
		unit
	})
);
const openLine = Arbitrary.map(
	Arbitrary.all({
		n: between(0, 1_000_000),
		sale: Arbitrary.schema(Schema.Boolean),
		quantity: between(1, 300),
		day: between(-5, 40),
		dated: between(0, 9),
		reserved: between(0, 3)
	}),
	({ n, sale, quantity, day, dated, reserved }) =>
		open(
			`L${n}`,
			sale ? 'sales' : 'purchasing',
			String(quantity),
			dated === 0 ? null : addDays(TODAY, day),
			{
				reserved: sale && reserved === 0 ? String(Math.min(quantity, 20)) : '0'
			}
		)
);
it.prop(
	'one sweep of a row gives every day what a day at a time gives',
	[
		Arbitrary.array(historyRow, { maxLength: 24 }),
		Arbitrary.array(openLine, { maxLength: 12 }),
		between(0, 120),
		between(-60, 40),
		between(1, 50),
		between(0, 3)
	],
	([history, lines, stocked, start, length, read]) => {
		const projection = project({
			today: TODAY,
			stock: new Map([['group:SH', BigDecimal.fromStringUnsafe(String(stocked))]]),
			unit: 'kg',
			lines: lines.filter(
				(line, index) => lines.findIndex((other) => other.lineId === line.lineId) === index
			)
		});
		const books: Books = {
			projection,
			history,
			unit: 'kg',
			knownThrough: read === 0 ? null : addDays(TODAY, -read)
		};
		const dates = Array.from({ length }, (_, index) => addDays(TODAY, start + index));
		const swept = rowDays(books, TODAY, dates);
		dates.forEach((day, index) => {
			expect(shown(swept[index]?.balance ?? null), `balance ${day}`).toBe(
				shown(balanceOn(books, TODAY, day))
			);
			expect(shown(swept[index]?.change ?? null), `change ${day}`).toBe(
				shown(changeOn(books, TODAY, day))
			);
		});
	},
	{ arbitrary: { runs: 500 } }
);
