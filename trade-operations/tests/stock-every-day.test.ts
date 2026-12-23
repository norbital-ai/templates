// The whole of one product's stock as a closed system, lived at random: what it opened with, the documents Kingdee audits,
// changes and undoes, dated any day, and the orders that are written, changed, shipped, closed and voided. After every
// input, each day from the first kept to the last planned is held to the definition `docs/0008-proof.lean` proves (`truth`).
import { PlainDate } from '@norbital-ai/fuselage';
import { expect, it as test } from '@effect/vitest';
import { BigDecimal } from 'effect';
import { restatedDays } from '../src/integration/kingdee/stock-days.js';
import { dayFigures, rowDays, type Books } from '../src/lib/delivery-board.js';
import { datedAhead, project, supplyPoints, type OrderLine } from '../src/lib/projection.js';
import { addDays } from '../src/lib/quantities.js';

const START = PlainDate.make('2026-10-01');
const on = (day: number) => addDays(START, day);
/** Days checked past the last one anything is dated. */
const LAST = 60;
const ROUNDS = 60;

type Doc = { readonly region: string; readonly dated: number; readonly quantity: number };
type Row = {
	readonly region: string;
	readonly dated: number | null;
	/** What is open of it: a sale takes it out. */
	readonly open: number;
	readonly buys: boolean;
	readonly reserved: number;
};
const sum = (values: readonly number[]) => values.reduce((total, value) => total + value, 0);

/** One life of the system, with Kingdee's own way of keeping stock: a running figure, moved as each document comes and goes. */
const life = (whole: (least: number, most: number) => number) => {
	const regions = ['EAST', 'WEST'] as const;
	const opened = { EAST: whole(0, 120), WEST: whole(0, 60) };
	const now: Record<string, number> = { ...opened };
	const docs = new Map<number, Doc>();
	const rows = new Map<number, Row>();
	const written = new Map<string, Map<string, string>>(regions.map((name) => [name, new Map()]));
	let next = 1;
	let today = 1;
	const pick = <A>(from: ReadonlyMap<number, A>) => [...from][whole(0, from.size - 1)];
	const settle = (id: number, doc: Doc | null) => {
		const before = docs.get(id);
		if (before) now[before.region] = (now[before.region] ?? 0) - before.quantity;
		if (doc) {
			now[doc.region] = (now[doc.region] ?? 0) + doc.quantity;
			docs.set(id, doc);
		} else docs.delete(id);
	};
	const dated = () => Math.max(0, today + whole(-9, 6));
	const inputs = {
		'a receipt or a delivery with no order here': () =>
			settle(next++, {
				region: regions[whole(0, 1)] ?? 'EAST',
				dated: dated(),
				quantity: whole(-50, 50)
			}),
		'an audited document changed': () => {
			const found = pick(docs);
			if (found) settle(found[0], { ...found[1], dated: dated(), quantity: whole(-50, 50) });
		},
		'an audit undone, or a document voided': () => {
			const found = pick(docs);
			if (found) settle(found[0], null);
		},
		'an order written': () => {
			const open = whole(1, 60);
			const buys = whole(0, 2) === 0;
			rows.set(next++, {
				region: regions[whole(0, 1)] ?? 'EAST',
				dated: whole(0, 9) === 0 ? null : today + whole(-2, 25),
				open,
				buys,
				reserved: buys || whole(0, 2) > 0 ? 0 : whole(1, open)
			});
		},
		'an order given another date': () => {
			const found = pick(rows);
			if (found) rows.set(found[0], { ...found[1], dated: today + whole(-4, 25) });
		},
		'part of an order, or all of it, delivered or received': () => {
			const found = pick(rows);
			if (!found) return;
			const [id, row] = found;
			const quantity = whole(1, row.open);
			settle(next++, {
				region: row.region,
				dated: dated(),
				quantity: row.buys ? quantity : -quantity
			});
			const open = row.open - quantity;
			if (open === 0) rows.delete(id);
			else rows.set(id, { ...row, open, reserved: Math.min(row.reserved, open) });
		},
		'an order closed or voided': () => {
			const found = pick(rows);
			if (found) rows.delete(found[0]);
		},
		'a transfer': () => {
			const day = dated();
			const quantity = whole(1, 30);
			settle(next++, { region: 'EAST', dated: day, quantity: -quantity });
			settle(next++, { region: 'WEST', dated: day, quantity });
		},
		'a night': () => {
			today += 1;
		}
	};
	/** The feed's read: what it writes stays, as its rows do. */
	const read = () => {
		for (const region of regions) {
			const kept = written.get(region) ?? new Map<string, string>();
			for (const row of restatedDays(
				{
					now: BigDecimal.fromNumberUnsafe(now[region] ?? 0),
					moves: [...docs.values()]
						.filter((doc) => doc.region === region)
						.map((doc) => ({
							on: on(doc.dated),
							quantity: BigDecimal.fromNumberUnsafe(doc.quantity)
						})),
					written: kept
				},
				START,
				on(today)
			))
				kept.set(row.on_date, row.closing_on_hand);
		}
	};
	/** As a page works it out on a day. */
	const page = (as_of: number) => {
		const recorded = [...written].flatMap(([region_key, days]) =>
			[...days].map(([day, closing_on_hand]) => ({
				region_key,
				on_date: PlainDate.unsafe(day),
				closing_on_hand,
				unit: 'kg'
			}))
		);
		const ahead = datedAhead(
			recorded.filter((row) => row.on_date >= on(as_of)),
			'kg'
		);
		if (ahead === null) throw new Error('Every day is in one unit');
		const projection = project({
			today: on(as_of),
			stock: new Map(
				Object.entries(now).map(([name, held]) => [name, BigDecimal.fromNumberUnsafe(held)])
			),
			unit: 'kg',
			datedAhead: ahead,
			lines: [...rows].map(([id, row]): OrderLine => ({
				kind: 'order',
				lineId: String(id),
				line: null,
				orderId: null,
				orderNumber: String(id),
				direction: row.buys ? 'purchasing' : 'sales',
				linked: true,
				ownerId: null,
				ownerName: null,
				batchLabel: '',
				date: row.dated === null ? null : on(row.dated),
				openQty: String(row.open),
				reserved: String(row.reserved),
				unit: 'kg',
				orderedOn: null,
				createdAt: '2026-10-01T00:00:00Z',
				regionKey: row.region,
				unaudited: false,
				held: false
			}))
		});
		const history = recorded.filter((row) => row.on_date < on(as_of));
		return { projection, history, unit: 'kg', knownThrough: on(as_of - 1) } satisfies Books;
	};
	/** THE TRUTH of a day: what it opened with, every document dated up to then, and every open row due by then. */
	const truth = (as_of: number, day: number) =>
		sum(Object.values(opened)) +
		sum([...docs.values()].map((doc) => (doc.dated <= day ? doc.quantity : 0))) +
		sum(
			[...rows.values()].map((row) =>
				row.dated !== null && as_of <= row.dated && row.dated <= day
					? row.buys
						? row.open
						: -row.open
					: 0
			)
		);
	/** What the figure from today on leaves out besides: goods set aside for a later delivery. */
	const keptForLater = (as_of: number, day: number) =>
		day < as_of
			? 0
			: sum([...rows.values()].map((row) => ((row.dated ?? -1) > day ? row.reserved : 0)));
	return { inputs, read, page, truth, keptForLater, today: () => today, docs, rows };
};

test('after any input, every day passed, today and ahead is what the documents and the open orders make of it', () => {
	let state = 20261222;
	const whole = (least: number, most: number) => {
		state = (state * 48271) % 2147483647;
		return most < least ? least : least + (state % (most - least + 1));
	};
	const said = (value: BigDecimal.BigDecimal | null | undefined) =>
		value ? Number(BigDecimal.format(value)) : null;
	const seen = { days: 0, below_zero: 0, dated_ahead: 0, dated_back: 0 };
	for (let round = 0; round < ROUNDS; round += 1) {
		const system = life(whole);
		const kinds = Object.entries(system.inputs);
		for (let step = 0; step < 40; step += 1) {
			const [kind, input] = kinds[whole(0, kinds.length - 1)] ?? [];
			input?.();
			system.read();
			const today = system.today();
			for (const doc of system.docs.values()) {
				if (doc.dated > today) seen.dated_ahead += 1;
				if (doc.dated < today) seen.dated_back += 1;
			}
			const books = system.page(today);
			const dates = Array.from({ length: LAST }, (_, day) => on(day));
			const row = rowDays(books, on(today), dates);
			const chart = supplyPoints(books.projection, {
				today: on(today),
				unit: 'kg',
				ahead: LAST - 1 - today,
				back: today,
				history: books.history,
				known_through: books.knownThrough
			});
			const what = `round ${round}, step ${step} (${kind}), today ${today}`;
			const expected = dates.map(
				(_, day) => system.truth(today, day) - system.keptForLater(today, day)
			);
			expect(
				row.map(({ balance }) => said(balance)),
				what
			).toEqual(expected);
			expect(row.slice(1).map(({ change }) => said(change))).toEqual(
				expected.slice(1).map((after, index) => after - (expected[index] ?? 0))
			);
			expect(
				chart.map(({ past, available, needed }, day) =>
					day < today ? past : (available ?? 0) - (needed ?? 0)
				),
				what
			).toEqual(expected);
			// a day's figures add up to it
			for (const day of [today, today + 1, today + 2]) {
				const figures = dayFigures(books, on(today), on(day));
				if (figures.kind === 'past') continue;
				expect(
					(said(figures.before) ?? 0) -
						(figures.kind === 'today' ? (said(figures.reserved) ?? 0) : 0) -
						(said(figures.out) ?? 0) +
						(said(figures.in) ?? 0),
					what
				).toBe(expected[day]);
			}
			seen.days += LAST;
			for (let day = 0; day < LAST; day += 1)
				if (system.truth(today, day) < 0) seen.below_zero += 1;
			// a page left open past midnight, before anything is read again
			const later = rowDays(system.page(today + 1), on(today + 1), dates.slice(today + 1));
			expect(
				later.map(({ balance }) => said(balance)),
				`${what}, the next day`
			).toEqual(
				later.map(
					(_, index) =>
						system.truth(today + 1, today + 1 + index) -
						system.keptForLater(today + 1, today + 1 + index)
				)
			);
		}
	}
	expect(seen.days).toBe(ROUNDS * 40 * LAST);
	expect(seen.below_zero).toBeGreaterThan(4_000);
	expect(seen.dated_ahead).toBeGreaterThan(1_000);
	expect(seen.dated_back).toBeGreaterThan(4_000);
});
