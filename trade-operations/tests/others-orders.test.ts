// What a reader is told of the orders they may not read: how many and how much, so that every figure adds up for
// everyone, and nothing of the orders themselves.
import { PlainDate, type Id } from '@norbital-ai/fuselage';
import { expect, it } from '@effect/vitest';
import { Effect } from 'effect';
import { boardDays, rowDays, sumDay } from '../src/lib/delivery-board.js';
import {
	pastLinesRead,
	pastOthersOf,
	pastOthersRead,
	type PastOthers
} from '../src/lib/past-orders.js';
import { formatQty } from '../src/lib/quantities.js';
import { othersRead, stockProjection } from '../src/lib/stock-availability.js';
import { CUSTOMER, workspace, type T } from './kit.js';
import { LAST_WEEK, NEXT_WEEK, TODAY, orderOf, stock } from './stock-kit.js';
import { stockOf } from './reads.js';
import { firstRow, fixtureId } from './test-runtime.js';
import { committed } from '@norbital-ai/fuselage-cli/test';

type Member = ReturnType<T['member']>;
/** An order of one line for a salesperson, at a price of its own. */
const sell = (
	t: T,
	owner: Member,
	quantity: string,
	due: PlainDate,
	{ price = '4', reserved }: { readonly price?: string; readonly reserved?: string } = {}
) =>
	Effect.gen(function* () {
		const order = orderOf(quantity, due, reserved === undefined ? {} : { reserved });
		const outcome = yield* (yield* t.as(t.admin)).create.orders([
			{
				...order,
				owner: fixtureId('sys_user', owner.id),
				lines: order.lines.map((line) => ({ ...line, unit_price: price }))
			}
		]);
		return committed(outcome).of('orders').id;
	});

/** Everything a reader's stock pages read, as they read it, and what they work out of it. */
const seenBy = (t: T, reader: Member) =>
	Effect.gen(function* () {
		const as = yield* t.as(reader);
		const answer = yield* stockOf(as);
		const sums = yield* as.query.order_lines(othersRead);
		const range = { from: LAST_WEEK, until: TODAY };
		const past = yield* as.query.order_lines(pastLinesRead(TODAY, range));
		const pastSums = yield* as.query.order_lines(pastOthersRead(TODAY, range));
		const pastOthers = pastOthersOf(pastSums.rows, past.rows, TODAY);
		const [product] = stockProjection(answer, {
			today: TODAY,
			others: sums.rows
		}).products;
		if (!product) throw new Error('Expected the product');
		const { projection } = product;
		const board = boardDays(
			projection,
			{ lines: past.rows, others: pastOthers, from: LAST_WEEK },
			new Map(),
			'kg',
			TODAY
		);
		const dates = Array.from({ length: 15 }, (_, index) =>
			PlainDate.unsafe(new Date(Date.UTC(2026, 9, 3 + index)).toISOString().slice(0, 10))
		);
		const books = { projection, history: [], unit: 'kg', knownThrough: null };
		return {
			/** Every answer the reader was sent. */
			sent: JSON.stringify([answer, sums, past, pastSums]),
			region: product.regions.map(({ reserved, due, available }) => [reserved, due, available]),
			/** Each day from today on: what it leaves, and how many orders move on it. */
			days: dates.map((day) => [
				day,
				sumDay(board.days.get(day))?.orders ?? 0,
				...(day >= TODAY
					? rowDays(books, TODAY, [day]).map(({ balance }) => balance && formatQty(balance))
					: [])
			]),
			named: projection.deliveries.flatMap(({ line }) =>
				line.kind === 'order' ? [line.orderNumber] : []
			),
			others: projection.deliveries.flatMap(({ line, open }) =>
				line.kind === 'others' ? [[line.lines, formatQty(open)]] : []
			),
			pastOthers: pastOthers.map(
				({ lines, quantity, outcome }: PastOthers) => [lines, formatQty(quantity), outcome] as const
			)
		};
	});

it.live(
	"a salesperson's board counts colleagues' orders by how many and how much, and is sent nothing of them",
	() =>
		Effect.gen(function* () {
			const t = yield* workspace();
			yield* stock(t, '100');
			const anna = t.member(['sales'], { teams: ['sales'], email: 'anna@test.example' });
			const ben = t.member(['sales'], { teams: ['sales'], email: 'ben@test.example' });
			const mia = t.member(['manager'], { teams: ['commercial_managers'] });
			const own = yield* sell(t, anna, '30', NEXT_WEEK);
			const ownPast = yield* sell(t, anna, '7', LAST_WEEK);
			const theirs = [
				yield* sell(t, ben, '40', NEXT_WEEK, { price: '9.87', reserved: '10' }),
				yield* sell(t, ben, '15', TODAY, { price: '9.87' }),
				yield* sell(t, ben, '20', LAST_WEEK, { price: '9.87' })
			];
			const { orders, order_lines } = yield* Effect.all(
				{
					orders: (yield* t.as(t.admin)).query.orders({
						name: 'row',
						where: { id: { in: [own, ownPast, ...theirs] } },
						limit: 5
					}),
					order_lines: (yield* t.as(t.admin)).query.order_lines({
						name: 'row',
						where: { order: { in: theirs } },
						limit: 5
					})
				},
				{ concurrency: 'unbounded' }
			);
			const numberOf = (order: Id<'orders'>) =>
				orders.rows.find(({ id }) => id === order)?.number ?? '';

			const seller = yield* seenBy(t, anna);
			const manager = yield* seenBy(t, mia);
			// every figure adds up the same for both: what is reserved and due, what each day leaves, how many orders move
			expect(seller.region).toEqual(manager.region);
			expect(seller.region).toEqual([['10', '15', '75']]);
			expect(seller.days).toEqual(manager.days);
			expect(seller.days.filter(([, orders]) => orders !== 0)).toEqual([
				['2026-10-03', 2],
				['2026-10-10', 1, '75'],
				['2026-10-17', 2, '15']
			]);
			// the salesperson names only their own; colleagues' are a count and a quantity
			expect(seller.named).toEqual([numberOf(own)]);
			expect(seller.others).toEqual([
				[1, '15'],
				[1, '40']
			]);
			expect(seller.pastOthers).toEqual([[1, '20', 'none']]);
			// the manager reads all of their team's orders whole, and nothing is left over as others'
			expect(manager.named.toSorted()).toEqual(
				[numberOf(own), numberOf(theirs[0] ?? own), numberOf(theirs[1] ?? own)].toSorted()
			);
			expect(manager.others).toEqual([]);
			expect(manager.pastOthers).toEqual([]);

			// nothing the salesperson was sent names a colleague's order, its customer, its price or its owner
			const told = [
				...theirs.flatMap((order) => [order, numberOf(order)]),
				...order_lines.rows.flatMap(({ id, net, total }) => [id, net, total]),
				'9.87',
				ben.id,
				CUSTOMER,
				...orders.rows.flatMap(({ party_name }) => (party_name ? [party_name] : []))
			];
			for (const leak of told) expect(seller.sent).not.toContain(leak);
			// the manager is sent their team's orders as before
			expect(manager.sent).toContain(numberOf(theirs[0] ?? own));
		})
);

it.live("a salesperson reads colleagues' lines only in sums: no query names their orders", () =>
	Effect.gen(function* () {
		const t = yield* workspace();
		yield* stock(t, '100');
		const anna = t.member(['sales'], { teams: ['sales'] });
		const ben = t.member(['sales'], { teams: ['sales'] });
		yield* sell(t, anna, '30', NEXT_WEEK);
		const theirs = yield* sell(t, ben, '40', NEXT_WEEK, { price: '9.87' });
		const as = yield* t.as(anna);
		// the lines and batches of the schedule are their own only
		const scheduled = yield* as.query.order_lines({ name: 'schedule', limit: 100 });
		const order_groups = yield* as.query.order_groups({ name: 'schedule', limit: 100 });
		for (const { order } of [...scheduled.rows, ...order_groups.rows])
			expect(order?.id).not.toBe(theirs);
		// what the sums are read from holds how much moves which way and when, and nothing of whose order it is
		const flow = yield* as.query.order_lines({ name: 'flow', limit: 100 });
		expect(flow.rows.length).toBeGreaterThan(0);
		const keys = new Set(
			flow.rows.flatMap(({ order, ...line }) => [
				...Object.keys(line),
				...Object.keys(order ?? {}).map((key) => `order.${key}`)
			])
		);
		for (const kept of [
			'number',
			'party',
			'party_name',
			'owner',
			'owner_name',
			'currency',
			'total'
		])
			expect([...keys].filter((key) => key.endsWith(kept))).toEqual([]);
		expect(JSON.stringify(flow.rows)).not.toContain('9.87');
	})
);

it.live(
	"a team holding all_orders reads colleagues' orders in full: who sees what is the team's, not the code's",
	() =>
		Effect.gen(function* () {
			const t = yield* workspace();
			yield* stock(t, '100');
			const anna = t.member(['sales', 'all_orders'], { teams: ['sales'] });
			const ben = t.member(['sales'], { teams: ['sales'] });
			yield* sell(t, anna, '30', NEXT_WEEK);
			const theirs = yield* sell(t, ben, '40', NEXT_WEEK);
			const as = yield* t.as(anna);
			const order_lines = yield* as.query.order_lines({ name: 'schedule', limit: 100 });
			expect(order_lines.rows.map(({ order }) => order?.id)).toContain(theirs);
			const orders = yield* as.query.orders({ name: 'row', where: { id: { eq: theirs } } });
			expect(orders.rows).toHaveLength(1);
			// Logistics holding it reads the same order with its prices, but nobody's commission
			const vera = yield* t.as(t.member(['logistics', 'all_orders'], { teams: ['logistics'] }));
			const priced = yield* vera.query.orders({
				name: 'default',
				where: { id: { eq: theirs } }
			});
			expect(Number(firstRow(firstRow(priced.rows).lines).unit_price)).toBeGreaterThan(0);
			expect((yield* Effect.exit(vera.query.commission_runs({ name: 'row', limit: 1 })))._tag).toBe(
				'Failure'
			);
		})
);
