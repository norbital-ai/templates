import { PlainDate } from '@norbital-ai/fuselage';
import { expect, it as test } from '@effect/vitest';
import { BigDecimal } from 'effect';
import {
	closingOn,
	firstShort,
	impact,
	leftBy,
	project,
	supplyPoints,
	type Answer,
	type OpenLine,
	type OrderLine,
	type Projection
} from '../src/lib/projection.js';
import { formatQty } from '../src/lib/quantities.js';

// The example every picture of the design is told on: today is 6 January, 100 of RESIN, PO 114 brings 150 on the 25th.
const TODAY = PlainDate.make('2027-01-06');
const SHANGHAI = 'group:SH';
const TIANJIN = 'group:TJ';
const line = (
	orderNumber: string,
	openQty: string,
	date: string | null,
	over: Partial<OrderLine> = {}
): OrderLine => ({
	kind: 'order',
	lineId: orderNumber,
	line: null,
	orderId: null,
	orderNumber,
	direction: 'sales',
	linked: true,
	ownerId: null,
	ownerName: null,
	batchLabel: '',
	date: date === null ? null : PlainDate.unsafe(date),
	openQty,
	reserved: '0',
	unit: 'kg',
	orderedOn: null,
	createdAt: '2027-01-04T00:00:00Z',
	regionKey: SHANGHAI,
	unaudited: false,
	held: false,
	...over
});
/** An order line by its number; the lines of others by how many they are. */
const nameOf = (line: OpenLine) =>
	line.kind === 'order' ? line.orderNumber : `others ${line.lines}`;
const purchase = (orderNumber: string, openQty: string, date: string | null, over = {}) =>
	line(orderNumber, openQty, date, { direction: 'purchasing', regionKey: null, ...over });
const N = line('N', '30', '2027-01-06');
const P = line('P', '60', '2027-01-07', { createdAt: '2027-01-06T00:00:00Z' });
const L = line('L', '60', '2027-01-20');
const Q = line('Q', '80', '2027-02-02');
const PO114 = purchase('PO 114', '150', '2027-01-25');
const projected = (
	lines: readonly OpenLine[],
	stock: Readonly<Record<string, string>> | null = { [SHANGHAI]: '100' },
	over: { readonly unit?: string | null; readonly includeDraftPurchases?: boolean } = {}
) =>
	project({
		today: TODAY,
		stock:
			stock &&
			new Map(Object.entries(stock).map(([key, held]) => [key, BigDecimal.fromStringUnsafe(held)])),
		unit: 'kg',
		lines,
		...over
	});
const said = (answer: Answer) =>
	answer.kind === 'short'
		? `short ${formatQty(answer.by)} until ${answer.until ?? 'never'}`
		: answer.kind === 'ok'
			? answer.on === 'stock'
				? 'ok stock'
				: `ok ${answer.purchase ?? `a purchase due ${answer.due}`}`
			: answer.kind;
/** Each delivery as the list walks it: what is left after it, and its answer. */
const told = ({ deliveries }: Projection) =>
	deliveries.map(({ line, left, answer }) => [nameOf(line), left && formatQty(left), said(answer)]);
const region = (projection: Projection, key: string) => {
	const found = projection.regions.find((count) => count.regionKey === key);
	return (
		found && {
			stock: formatQty(found.stock),
			reserved: formatQty(found.reserved),
			due: formatQty(found.due),
			available: formatQty(found.available)
		}
	);
};

test('reserved goods come out first, then each day in turn, and each delivery gets its answer', () => {
	const projection = projected([N, P, { ...L, reserved: '60' }, Q, PO114]);
	expect(told(projection)).toEqual([
		['N', '10', 'ok stock'],
		['P', '-50', 'short 50 until 2027-01-25'],
		['L', null, 'reserved'],
		['Q', '20', 'ok PO 114']
	]);
	expect(region(projection, SHANGHAI)).toEqual({
		stock: '100',
		reserved: '60',
		due: '30',
		available: '10'
	});
	const short = firstShort(projection);
	expect(short && [short.from, formatQty(short.by)]).toEqual(['2027-01-07', '50']);
	// the list itself: today, and each later day on which something moves, with its two running totals
	expect(
		projection.steps.map(({ day, there, wanted }) => [day, formatQty(there), formatQty(wanted)])
	).toEqual([
		['2027-01-06', '40', '30'],
		['2027-01-07', '40', '90'],
		['2027-01-20', '40', '90'],
		['2027-01-25', '190', '90'],
		['2027-02-02', '190', '170']
	]);
});

test('before today the stock is what Kingdee recorded, and the projection starts from today', () => {
	const projection = projected([N, P, { ...L, reserved: '60' }, Q, PO114]);
	const closing = (region_key: string, on_date: string, closing_on_hand: string) => ({
		region_key,
		on_date: PlainDate.unsafe(on_date),
		closing_on_hand,
		unit: 'kg'
	});
	const history = [
		closing(SHANGHAI, '2027-01-02', '130'),
		closing(TIANJIN, '2027-01-03', '20'),
		closing(SHANGHAI, '2027-01-05', '100')
	];
	const held = (day: string) => {
		const found = closingOn(history, PlainDate.unsafe(day), {
			unit: 'kg',
			known_through: PlainDate.unsafe('2027-01-05')
		});
		return found && formatQty(found);
	};
	// a balance stands until the next one, region by region; on a kept day before the first, nothing was held
	expect(['2027-01-01', '2027-01-02', '2027-01-04', '2027-01-05'].map(held)).toEqual([
		'0',
		'130',
		'150',
		'120'
	]);
	expect(leftBy(projection, PlainDate.unsafe('2027-01-05'))).toBeNull();
	expect(
		supplyPoints(projection, {
			today: TODAY,
			unit: 'kg',
			back: 2,
			ahead: 1,
			history,
			known_through: PlainDate.unsafe('2027-01-05')
		})
	).toEqual([
		{ date: '2027-01-04', past: 150, available: null, needed: null },
		{ date: '2027-01-05', past: 120, available: null, needed: null },
		{ date: '2027-01-06', past: 100, available: 40, needed: 30 },
		{ date: '2027-01-07', past: null, available: 40, needed: 90 }
	]);
});

test('a sale or a purchase dated before today is not counted, nor is what it had reserved', () => {
	const gone = [
		line('old', '500', '2027-01-05', { reserved: '40' }),
		purchase('old PO', '500', '2027-01-05'),
		// not even a quantity that cannot be read leaves the product unknown
		line('odd', '5', '2027-01-04', { unit: 'box' })
	];
	const projection = projected([N, P, ...gone]);
	expect(projection).toMatchObject({ known: true });
	expect(told(projection)).toEqual(told(projected([N, P])));
	expect(region(projection, SHANGHAI)).toEqual(region(projected([N, P]), SHANGHAI));
	expect(projection.uncounted.map(({ line, why }) => [nameOf(line), why])).toEqual([
		['old', 'passed'],
		['old PO', 'passed'],
		['odd', 'passed']
	]);
});

test('a new delivery moves only the rows after it, and the impact lists exactly those', () => {
	const without = projected([N, L, Q, PO114]);
	const withP = projected([N, P, L, Q, PO114]);
	expect(told(without)).toEqual([
		['N', '70', 'ok stock'],
		['L', '10', 'ok stock'],
		['Q', '80', 'ok PO 114']
	]);
	expect(told(withP)).toEqual([
		['N', '70', 'ok stock'],
		['P', '10', 'ok stock'],
		['L', '-50', 'short 50 until 2027-01-25'],
		['Q', '20', 'ok PO 114']
	]);
	expect(impact(without, withP).map(({ becomes, worse }) => [nameOf(becomes.line), worse])).toEqual(
		[
			['L', true],
			['Q', false]
		]
	);
	// a later date, less quantity, or a release makes nobody short
	expect(impact(withP, without).some(({ worse }) => worse)).toBe(false);
});

test('a give moves reserved goods between two deliveries and leaves the region as much reserved', () => {
	const projection = projected([N, { ...P, reserved: '50' }, { ...L, reserved: '10' }, Q, PO114]);
	expect(told(projection)).toEqual([
		['N', '10', 'ok stock'],
		['P', '0', 'ok stock'],
		['L', '-50', 'short 50 until 2027-01-25'],
		['Q', '20', 'ok PO 114']
	]);
	expect(region(projection, SHANGHAI)).toMatchObject({ reserved: '60', available: '10' });
});

test('answers are for the product over all regions, and what can be reserved is each region its own', () => {
	const projection = projected(
		[{ ...N, regionKey: TIANJIN }, P, { ...L, reserved: '60' }, Q, PO114],
		{ [SHANGHAI]: '70', [TIANJIN]: '30' }
	);
	expect(told(projection).slice(0, 2)).toEqual([
		['N', '10', 'ok stock'],
		['P', '-50', 'short 50 until 2027-01-25']
	]);
	expect(region(projection, SHANGHAI)).toEqual({
		stock: '70',
		reserved: '60',
		due: '0',
		available: '10'
	});
	// Tianjin's 30 are what N, which is due today, still needs
	expect(region(projection, TIANJIN)).toEqual({
		stock: '30',
		reserved: '0',
		due: '30',
		available: '0'
	});
});

test('a row that cannot be placed is counted the cautious way, with its flag', () => {
	// no date: counted on no day, today included, and what it reserved counts for nothing; it is listed until it has one
	const undated = projected([line('X', '30', null, { reserved: '30' }), P]);
	expect(told(undated)).toEqual([['P', '40', 'ok stock']]);
	expect(undated.uncounted.map(({ line, why }) => [nameOf(line), why])).toEqual([['X', 'no_date']]);
	expect(region(undated, SHANGHAI)).toEqual({
		stock: '100',
		reserved: '0',
		due: '0',
		available: '100'
	});

	// no warehouse: counted, it reserves nothing, and while it is due today it is due in every region
	const unplaced = projected(
		[line('X', '30', '2027-01-06', { regionKey: null, orderId: P.orderId, reserved: '30' }), P],
		{ [SHANGHAI]: '70', [TIANJIN]: '30' }
	);
	expect(region(unplaced, SHANGHAI)).toMatchObject({ reserved: '0', due: '30', available: '40' });
	expect(region(unplaced, TIANJIN)).toMatchObject({ due: '30', available: '0' });

	// a reservation never counts for more than is still to ship
	expect(region(projected([{ ...L, reserved: '90' }]), SHANGHAI)).toMatchObject({ reserved: '60' });

	expect(
		projected([line('X', '30', '2027-01-08', { unaudited: true, held: true })]).deliveries[0]?.flags
	).toEqual(['unaudited', 'held']);
});

test('supply in doubt is not counted: a purchase with no date, and one not yet in Kingdee', () => {
	const wanting = [line('X', '120', '2027-01-30')];
	const undated = projected([...wanting, purchase('PO 1', '50', null)]);
	expect(told(undated)).toEqual([['X', '-20', 'short 20 until never']]);
	expect(undated.uncounted.map(({ line, why }) => [nameOf(line), why])).toEqual([
		['PO 1', 'no_date']
	]);

	const draft = [...wanting, purchase('PO 2', '50', '2027-01-10', { linked: false })];
	expect(told(projected(draft))).toEqual([['X', '-20', 'short 20 until never']]);
	expect(told(projected(draft, undefined, { includeDraftPurchases: true }))).toEqual([
		['X', '30', 'ok PO 2']
	]);
});

test('a shortage is counted once: each delivery is short by its own quantity at most', () => {
	expect(
		told(projected([line('A', '30', '2027-01-08'), line('B', '40', '2027-01-09')], {}))
	).toEqual([
		['A', '-30', 'short 30 until never'],
		['B', '-70', 'short 40 until never']
	]);
});

test('a quantity that cannot be read, or stock never read, leaves the whole product unknown', () => {
	const unreadable = projected([N, line('X', '5', '2027-01-08', { unit: 'box' })]);
	expect(unreadable).toMatchObject({ known: false, stocked: true });
	// every delivery is still listed
	expect(told(unreadable)).toEqual([
		['N', null, 'unknown'],
		['X', null, 'unknown']
	]);
	expect(projected([N], null)).toMatchObject({ known: false, stocked: false });
	expect(told(projected([N], null))).toEqual([['N', null, 'unknown']]);
});

test('the same inputs give the same answers, in whatever order they are read', () => {
	const lines = [N, P, { ...L, reserved: '60' }, Q, PO114];
	expect(told(projected([...lines].reverse()))).toEqual(told(projected(lines)));
});

test('on one day the order written first comes first: by the date on it, then by when it was stored, then by its number', () => {
	// 100 in stock, two deliveries of 80 on one day, both brought in by one read of Kingdee
	const due = (orderNumber: string, over: Partial<OrderLine>) =>
		line(orderNumber, '80', '2027-01-08', { lineId: `id-${over.lineId ?? orderNumber}`, ...over });
	const first = (lines: readonly OpenLine[]) =>
		told(projected(lines)).map(([name, , answer]) => `${name} ${answer}`);
	// the order dated first, whatever its number or its line's id
	const dated = [
		due('SO-9', { orderedOn: PlainDate.unsafe('2027-01-02'), lineId: 'z' }),
		due('SO-2', { orderedOn: PlainDate.unsafe('2027-01-03'), lineId: 'a' })
	];
	expect(first(dated)).toEqual(['SO-9 ok stock', 'SO-2 short 60 until never']);
	expect(first(dated.toReversed())).toEqual(first(dated));
	// dated the same day: the one stored here first
	const stored = [
		due('SO-9', {
			orderedOn: PlainDate.unsafe('2027-01-02'),
			createdAt: '2027-01-04T08:00:00.000Z'
		}),
		due('SO-2', {
			orderedOn: PlainDate.unsafe('2027-01-02'),
			createdAt: '2027-01-04T09:00:00.000Z'
		})
	];
	expect(first(stored)).toEqual(['SO-9 ok stock', 'SO-2 short 60 until never']);
	// stored in the same moment, as one read of Kingdee stores them: the lower number, read as a number, not the line's id
	const together = [
		due('SO-10', { orderedOn: PlainDate.unsafe('2027-01-02'), lineId: 'a' }),
		due('SO-9', { orderedOn: PlainDate.unsafe('2027-01-02'), lineId: 'z' })
	];
	expect(first(together)).toEqual(['SO-9 ok stock', 'SO-10 short 60 until never']);
	// an order only Kingdee holds has no date here, and comes after those that have one
	const kingdee = [
		due('XS-1', { orderedOn: null }),
		due('SO-9', { orderedOn: PlainDate.unsafe('2027-01-05') })
	];
	expect(first(kingdee)).toEqual(['SO-9 ok stock', 'XS-1 short 60 until never']);
});

test('a past day is read from its own month: a region with no row in it held nothing', () => {
	const closing = (region_key: string, on_date: string, closing_on_hand: string) => ({
		region_key,
		on_date: PlainDate.unsafe(on_date),
		closing_on_hand,
		unit: 'kg'
	});
	// Shanghai held 130 through December and January; Tianjin's 20 left on 28 December, so January opens without it
	const history = [
		closing(SHANGHAI, '2026-12-01', '130'),
		closing(TIANJIN, '2026-12-01', '20'),
		closing(TIANJIN, '2026-12-28', '0'),
		closing(SHANGHAI, '2027-01-01', '130'),
		closing(SHANGHAI, '2027-01-04', '90')
	];
	const held = (day: string, rows = history) => {
		const found = closingOn(rows, PlainDate.unsafe(day), {
			unit: 'kg',
			known_through: PlainDate.unsafe('2027-01-05')
		});
		return found && formatQty(found);
	};
	expect(
		['2026-12-27', '2026-12-28', '2026-12-31', '2027-01-01', '2027-01-03', '2027-01-05'].map(
			(day) => held(day)
		)
	).toEqual(['150', '130', '130', '130', '130', '90']);
	// January's rows alone say the same of January: nothing older is needed
	const january = history.filter(({ on_date }) => on_date >= '2027-01-01');
	expect(['2027-01-01', '2027-01-03', '2027-01-05'].map((day) => held(day, january))).toEqual([
		'130',
		'130',
		'90'
	]);
	// and a row of an earlier month never stands in for a month that has none: Tianjin's December says nothing of January
	expect(held('2027-01-02', [closing(TIANJIN, '2026-12-01', '20')])).toBe('0');
});

/** The same numbers every run: a fixed sequence, so a failure can be looked at again. */
const sequence = (seed: number) => {
	let state = seed;
	const next = () => (state = (state * 48271) % 2147483647) / 2147483647;
	const whole = (least: number, most: number) => least + Math.floor(next() * (most - least + 1));
	const one = <A>(from: readonly A[]) => from[whole(0, from.length - 1)];
	return { next, whole, one };
};
type Chance = ReturnType<typeof sequence>;
const onDay = (offset: number) => PlainDate.addDays(TODAY, offset);
const amount = (quantity: string) => Number(quantity);
type World = {
	readonly today: PlainDate;
	readonly stock: Readonly<Record<string, string>>;
	readonly lines: readonly OpenLine[];
};
const worked = ({ today, stock, lines }: World) =>
	project({
		today,
		stock: new Map(Object.entries(stock).map(([key, n]) => [key, BigDecimal.fromStringUnsafe(n)])),
		unit: 'kg',
		lines
	});
/** Some stock, deliveries of the past and the future, a few of them reserved out of their region, and purchases. */
const world = (chance: Chance): World => {
	const stock = {
		[SHANGHAI]: String(chance.whole(0, 200)),
		[TIANJIN]: String(chance.whole(0, 120))
	};
	const left = new Map(Object.entries(stock).map(([key, held]) => [key, amount(held)]));
	const placed = () => `2027-01-0${chance.whole(1, 6)}T00:00:00Z`;
	const sales = Array.from({ length: chance.whole(2, 8) }, (_, index) => {
		const offset = chance.whole(-4, 30);
		const regionKey = chance.one([SHANGHAI, SHANGHAI, TIANJIN, null]) ?? null;
		const quantity = chance.whole(1, 90);
		const free = regionKey === null || offset < 0 ? 0 : (left.get(regionKey) ?? 0);
		const reserved = chance.next() < 0.4 ? chance.whole(0, Math.min(free, quantity)) : 0;
		if (regionKey !== null) left.set(regionKey, free - reserved);
		return line(`S${index}`, String(quantity), onDay(offset), {
			regionKey,
			reserved: String(reserved),
			createdAt: placed()
		});
	});
	const bought = Array.from({ length: chance.whole(0, 4) }, (_, index) =>
		purchase(`PO ${index}`, String(chance.whole(1, 120)), onDay(chance.whole(-4, 34)), {
			createdAt: placed()
		})
	);
	return { today: TODAY, stock, lines: [...sales, ...bought] };
};
const replaced = (from: World, ...next: readonly OpenLine[]): World => ({
	...from,
	lines: from.lines.map((old) => next.find(({ lineId }) => lineId === old.lineId) ?? old)
});
const without = (from: World, gone: OpenLine): World => ({
	...from,
	lines: from.lines.filter(({ lineId }) => lineId !== gone.lineId)
});
const moved = (from: World, key: string | null, by: number): World => ({
	...from,
	stock: {
		...from.stock,
		[key ?? SHANGHAI]: String(amount(from.stock[key ?? SHANGHAI] ?? '0') + by)
	}
});
/** A change to a random delivery or purchase: the world after it, whom it is about, and whom it may make short. */
type Changed = {
	readonly becomes: World;
	readonly about: readonly string[];
	/** Where a delivery stands in the list before and after the change, and the day it counts on. */
	readonly may: (at: {
		readonly was: number;
		readonly is: number;
		readonly day: PlainDate;
		readonly place: (id: string, when: 'was' | 'is') => number;
	}) => boolean;
};
type Subjects = { readonly from: World; readonly chance: Chance };
const nobody = () => false;
/** It stands after another in the list; one whose date has passed stands nowhere, and nobody is after it. */
const follows = (place: number, other: number) => other >= 0 && place > other;
const salesOf = ({ from, chance }: Subjects, fits: (found: OpenLine) => boolean = () => true) =>
	chance.one(from.lines.filter((found) => found.direction === 'sales' && fits(found)));
const purchaseOf = ({ from, chance }: Subjects) =>
	chance.one(from.lines.filter(({ direction }) => direction === 'purchasing'));
/** The day a line counts on; `null` when its date has passed. */
const dueOn = ({ date }: OpenLine, today: PlainDate) =>
	date === null ? today : date < today ? null : date;
const dueBy = (found: OpenLine, day: PlainDate) => {
	const on = dueOn(found, TODAY);
	return on !== null && on <= day;
};
/** Two deliveries of one region, the first holding a reservation, the second able to take some of it. */
const pairOf = (subjects: Subjects, later: boolean) => {
	const list = worked(subjects.from).deliveries.map((delivery) => delivery.line);
	const giver = salesOf(subjects, (found) => amount(found.reserved) > 0);
	const taker =
		giver &&
		subjects.chance.one(
			list.filter(
				(found, place) =>
					found.lineId !== giver.lineId &&
					found.regionKey === giver.regionKey &&
					dueOn(found, TODAY) === found.date &&
					amount(found.openQty) > amount(found.reserved) &&
					place > list.findIndex(({ lineId }) => lineId === giver.lineId) === later
			)
		);
	if (!giver || !taker) return null;
	const by = subjects.chance.whole(
		1,
		Math.min(amount(giver.reserved), amount(taker.openQty) - amount(taker.reserved))
	);
	return {
		giver,
		taker,
		becomes: replaced(
			subjects.from,
			{ ...giver, reserved: String(amount(giver.reserved) - by) },
			{ ...taker, reserved: String(amount(taker.reserved) + by) }
		)
	};
};
const kinds: Readonly<Record<string, (subjects: Subjects) => Changed | null>> = {
	'a new delivery': ({ from, chance }) => ({
		becomes: {
			...from,
			lines: [
				...from.lines,
				line('new', String(chance.whole(1, 90)), onDay(chance.whole(-2, 30)), {
					createdAt: '2027-01-06T09:00:00Z'
				})
			]
		},
		about: ['new'],
		may: ({ is, place }) => follows(is, place('new', 'is'))
	}),
	'more quantity': (subjects) => {
		const own = salesOf(subjects);
		return own
			? {
					becomes: replaced(subjects.from, {
						...own,
						openQty: String(amount(own.openQty) + subjects.chance.whole(1, 60))
					}),
					about: [own.lineId],
					may: ({ is, place }) => follows(is, place(own.lineId, 'is'))
				}
			: null;
	},
	'an earlier date': (subjects) => {
		const own = salesOf(subjects, ({ date }) => date !== null && date > TODAY);
		return own?.date
			? {
					becomes: replaced(subjects.from, {
						...own,
						date: PlainDate.addDays(own.date, -subjects.chance.whole(1, 12))
					}),
					about: [own.lineId],
					may: ({ was, is, place }) =>
						follows(is, place(own.lineId, 'is')) && was < place(own.lineId, 'was')
				}
			: null;
	},
	'a new date for one whose date had passed': (subjects) => {
		const own = salesOf(subjects, (found) => dueOn(found, TODAY) === null);
		return own
			? {
					becomes: replaced(subjects.from, { ...own, date: onDay(subjects.chance.whole(0, 20)) }),
					about: [own.lineId],
					may: ({ is, place }) => follows(is, place(own.lineId, 'is'))
				}
			: null;
	},
	'a later date': (subjects) => {
		const own = salesOf(subjects, (found) => dueOn(found, TODAY) !== null);
		return own?.date
			? {
					becomes: replaced(subjects.from, {
						...own,
						date: PlainDate.addDays(own.date, subjects.chance.whole(1, 20))
					}),
					about: [own.lineId],
					may: nobody
				}
			: null;
	},
	'another warehouse': (subjects) => {
		const own = salesOf(subjects);
		return own
			? {
					becomes: replaced(subjects.from, {
						...own,
						regionKey: own.regionKey === SHANGHAI ? TIANJIN : SHANGHAI,
						reserved: '0'
					}),
					about: [own.lineId],
					may: nobody
				}
			: null;
	},
	'a reservation': (subjects) => {
		const own = salesOf(
			subjects,
			(found) =>
				found.regionKey !== null &&
				dueOn(found, TODAY) === found.date &&
				amount(found.openQty) > amount(found.reserved)
		);
		return own
			? {
					becomes: replaced(subjects.from, {
						...own,
						reserved: String(subjects.chance.whole(amount(own.reserved) + 1, amount(own.openQty)))
					}),
					about: [own.lineId],
					may: ({ was, place }) => was < place(own.lineId, 'was')
				}
			: null;
	},
	'a give to a later delivery': (subjects) => {
		const pair = pairOf(subjects, true);
		return (
			pair && {
				becomes: pair.becomes,
				about: [pair.giver.lineId, pair.taker.lineId],
				may: ({ was, place }) =>
					was > place(pair.giver.lineId, 'was') && was < place(pair.taker.lineId, 'was')
			}
		);
	},
	'a give to an earlier delivery': (subjects) => {
		const pair = pairOf(subjects, false);
		return (
			pair && {
				becomes: pair.becomes,
				about: [pair.giver.lineId, pair.taker.lineId],
				may: nobody
			}
		);
	},
	'a release': (subjects) => {
		const own = salesOf(subjects, ({ reserved }) => amount(reserved) > 0);
		return own
			? {
					becomes: replaced(subjects.from, {
						...own,
						reserved: String(subjects.chance.whole(0, amount(own.reserved) - 1))
					}),
					about: [own.lineId],
					may: nobody
				}
			: null;
	},
	'less quantity': (subjects) => {
		const own = salesOf(subjects, ({ openQty }) => amount(openQty) > 1);
		const quantity = own && subjects.chance.whole(1, amount(own.openQty) - 1);
		return own && quantity
			? {
					becomes: replaced(subjects.from, {
						...own,
						openQty: String(quantity),
						reserved: String(Math.min(quantity, amount(own.reserved)))
					}),
					about: [own.lineId],
					may: nobody
				}
			: null;
	},
	'a cancelled delivery': (subjects) => {
		const own = salesOf(subjects);
		return own ? { becomes: without(subjects.from, own), about: [own.lineId], may: nobody } : null;
	},
	'a DO out of its own reservation': (subjects) => {
		const own = salesOf(subjects, ({ reserved }) => amount(reserved) > 0);
		const shipped = own && subjects.chance.whole(1, amount(own.reserved));
		return own && shipped
			? {
					becomes: moved(
						replaced(subjects.from, {
							...own,
							openQty: String(amount(own.openQty) - shipped),
							reserved: String(amount(own.reserved) - shipped)
						}),
						own.regionKey,
						-shipped
					),
					about: [own.lineId],
					may: nobody
				}
			: null;
	},
	'a DO out of goods nobody reserved': (subjects) => {
		const own = salesOf(subjects, ({ reserved }) => amount(reserved) === 0);
		const shipped = own && subjects.chance.whole(1, amount(own.openQty));
		return own && shipped
			? {
					becomes: moved(
						replaced(subjects.from, { ...own, openQty: String(amount(own.openQty) - shipped) }),
						own.regionKey,
						-shipped
					),
					about: [own.lineId],
					// one whose date had passed was not counted: its goods were anyone's until it took them
					may: ({ was, place }) => {
						const own_place = place(own.lineId, 'was');
						return own_place < 0 || was < own_place;
					}
				}
			: null;
	},
	'a purchase of more, sooner or arrived': (subjects) => {
		const own = purchaseOf(subjects);
		if (!own?.date || own.date < TODAY) return null;
		const by = subjects.chance.whole(1, amount(own.openQty));
		const how = subjects.chance.one(['more', 'sooner', 'arrived']);
		return {
			becomes:
				how === 'more'
					? replaced(subjects.from, { ...own, openQty: String(amount(own.openQty) + by) })
					: how === 'sooner'
						? replaced(subjects.from, {
								...own,
								date:
									PlainDate.addDays(own.date, -by) < TODAY
										? TODAY
										: PlainDate.addDays(own.date, -by)
							})
						: moved(
								replaced(subjects.from, { ...own, openQty: String(amount(own.openQty) - by) }),
								SHANGHAI,
								by
							),
			about: [],
			may: nobody
		};
	},
	'a purchase of less, later or cancelled': (subjects) => {
		const own = purchaseOf(subjects);
		if (!own?.date) return null;
		const how = subjects.chance.one(['less', 'later', 'cancelled']);
		const from = dueOn(own, TODAY);
		return {
			becomes:
				how === 'less'
					? replaced(subjects.from, {
							...own,
							openQty: String(subjects.chance.whole(0, amount(own.openQty) - 1))
						})
					: how === 'later'
						? replaced(subjects.from, {
								...own,
								date: PlainDate.addDays(own.date, subjects.chance.whole(1, 30))
							})
						: without(subjects.from, own),
			about: [],
			may: ({ day }) => from !== null && day >= from
		};
	},
	'a new day': ({ from, chance }) => {
		const today = onDay(chance.whole(1, 5));
		return {
			becomes: { ...from, today },
			about: [],
			// a purchase that did not come by its date is no longer counted on
			may: () =>
				from.lines.some(
					(found) =>
						found.direction === 'purchasing' &&
						dueOn(found, TODAY) !== null &&
						dueOn(found, today) === null
				)
		};
	},
	'goods moved between regions': ({ from, chance }) => {
		const by = chance.whole(0, amount(from.stock[SHANGHAI] ?? '0'));
		return { becomes: moved(moved(from, SHANGHAI, -by), TIANJIN, by), about: [], may: nobody };
	},
	'stock that left any other way': ({ from, chance }) => ({
		becomes: moved(from, SHANGHAI, -chance.whole(1, 80)),
		about: [],
		may: () => true
	})
};

test('each kind of change makes short only whom the design names, whatever the situation', () => {
	for (const [kind, change] of Object.entries(kinds)) {
		const chance = sequence(7919);
		let tried = 0;
		let hit = 0;
		let reachable = false;
		for (let round = 0; round < 1500; round += 1) {
			const from = world(chance);
			const changed = change({ from, chance });
			if (!changed) continue;
			tried += 1;
			const was = worked(from);
			const is = worked(changed.becomes);
			const place = (id: string, when: 'was' | 'is') =>
				(when === 'was' ? was : is).deliveries.findIndex(({ line: { lineId } }) => lineId === id);
			for (const { becomes, worse } of impact(was, is)) {
				const id = becomes.line.lineId;
				const allowed = changed.may({
					was: place(id, 'was'),
					is: place(id, 'is'),
					day: becomes.day,
					place
				});
				reachable ||= allowed;
				if (!worse || changed.about.includes(id)) continue;
				hit += 1;
				expect(allowed, `${kind} made ${id} short in round ${round}`).toBe(true);
			}
		}
		// every kind was really tried, and one that may make someone short was seen doing it
		expect(tried, kind).toBeGreaterThan(200);
		expect(hit > 0, kind).toBe(reachable);
	}
});

test('every answer is the one a plain count gives, and reserved goods stay out of it', () => {
	const chance = sequence(104729);
	for (let round = 0; round < 1500; round += 1) {
		const from = world(chance);
		const projection = worked(from);
		const { deliveries, regions } = projection;
		const stock = Object.values(from.stock).reduce((sum, held) => sum + amount(held), 0);
		const counted = (found: OpenLine) =>
			found.regionKey === null || dueOn(found, TODAY) !== found.date ? 0 : amount(found.reserved);
		const sales = from.lines.filter(({ direction }) => direction === 'sales');
		const free = stock - sales.reduce((sum, found) => sum + counted(found), 0);
		for (const [index, { line: own, day, left, answer, rest }] of deliveries.entries()) {
			const wants = amount(own.openQty) - counted(own);
			expect(formatQty(rest)).toBe(String(wants));
			if (wants === 0) {
				expect(answer.kind).toBe('reserved');
				continue;
			}
			const arrived = from.lines
				.filter((found) => found.direction === 'purchasing' && dueBy(found, day))
				.reduce((sum, { openQty }) => sum + amount(openQty), 0);
			const wanted = deliveries
				.slice(0, index + 1)
				.reduce((sum, { line: each }) => sum + amount(each.openQty) - counted(each), 0);
			const over = free + arrived - wanted;
			expect(left && formatQty(left)).toBe(String(over));
			expect(answer.kind).toBe(over < 0 ? 'short' : 'ok');
			if (answer.kind === 'short')
				expect(formatQty(answer.by)).toBe(String(Math.min(-over, wants)));
			if (answer.kind === 'ok') expect(answer.on).toBe(free - wanted >= 0 ? 'stock' : 'purchase');
		}
		// the timeline: what is left at the end of a day is what is there by then, less all that is due by then
		for (const offset of [0, 1, 6, 20, 60]) {
			const on = PlainDate.addDays(TODAY, offset);
			const due = (direction: OpenLine['direction']) =>
				from.lines.filter((found) => found.direction === direction && dueBy(found, on));
			const arrived = due('purchasing').reduce((sum, { openQty }) => sum + amount(openQty), 0);
			const wanted = due('sales').reduce(
				(sum, found) => sum + amount(found.openQty) - counted(found),
				0
			);
			const left = leftBy(projection, on);
			expect(left && formatQty(left)).toBe(String(free + arrived - wanted));
		}
		for (const { regionKey, available, reserved } of regions) {
			const here = sales.filter((found) => found.regionKey === regionKey);
			const due = sales
				.filter(
					(found) =>
						dueOn(found, TODAY) === TODAY &&
						(found.regionKey === regionKey || found.regionKey === null)
				)
				.reduce((sum, found) => sum + amount(found.openQty) - counted(found), 0);
			const kept = here.reduce((sum, found) => sum + counted(found), 0);
			expect(formatQty(reserved)).toBe(String(kept));
			expect(formatQty(available)).toBe(
				String(amount(from.stock[regionKey ?? ''] ?? '0') - kept - due)
			);
		}
	}
});
