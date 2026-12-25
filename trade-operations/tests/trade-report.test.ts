import { PlainDate } from '@norbital-ai/fuselage';
import { Effect } from 'effect';
import { expect, it, layer } from '@effect/vitest';
import {
	shownGroups,
	tradeGroups,
	tradeTotals,
	unpaidOfOrders,
	linesWithoutCost,
	type TradeBasis,
	type TradeBy,
	type TradeGroup
} from '../src/lib/reports/trade.js';
import { orderScopes, ordersIn, type OrderScope } from '../src/lib/order-scope.js';
import { orderTotals, orderTotalsReads } from '../src/lib/order-totals.js';
import { businessRows } from './business-source.js';
import { CUSTOMER, PRODUCT, SUPPLIER, Trade, confirm, draft, shared } from './kit.js';
import { tradeOf } from './reads.js';
import { fixtureId } from './test-runtime.js';
import { committed } from '@norbital-ai/fuselage-cli/test';

const until = (from: string, until: string) => ({
	from: PlainDate.unsafe(from),
	until: PlainDate.unsafe(until)
});
const days = (from: string, to: string) => ({
	from: PlainDate.unsafe(from),
	to: PlainDate.unsafe(to)
});
/** What Kingdee answers of an order. */
const kingdee = (t: Trade['Service'], order: string, status: 'issued' | 'void', closed: boolean) =>
	t.db.write({
		text: 'UPDATE orders SET kingdee = $1::jsonb WHERE id = $2',
		params: [
			JSON.stringify({
				fid: order,
				reference: order,
				status,
				closed,
				version: '1',
				exchange_rate: '1'
			}),
			order
		]
	});
// each `draft` is 10 kg of the test resin at 2.00 with 9% tax: 0.01 tonnes for 20.00 without it

layer(shared(), { excludeTestServices: true })('what was sold in a period', (test) => {
	test.effect(
		'a period counts every sales order written in it, a closed one too, and never a voided one',
		() =>
			Effect.gen(function* () {
				const t = yield* Trade;
				const as = yield* t.as(t.admin);
				const sell = Effect.fnUntraced(function* (on: string) {
					const { order } = yield* draft(t, 'sales', undefined, on);
					yield* confirm(t, order);
					return order;
				});
				yield* sell('2026-10-05');
				yield* sell('2026-10-06');
				yield* kingdee(t, yield* sell('2026-10-06'), 'issued', true);
				yield* kingdee(t, yield* sell('2026-10-06'), 'void', false);
				const archived = yield* draft(t, 'sales', undefined, '2026-10-06');
				committed(
					yield* as.update.orders([
						{ target: yield* t.target('orders', archived.order), set: { archived: true } }
					])
				).of('orders');
				yield* confirm(t, (yield* draft(t, 'purchasing', undefined, '2026-10-06')).order);

				// the totals under the order lists and the report say the same of the same days, each side alike
				const summary = (
					direction: 'sales' | 'purchasing',
					within: Parameters<typeof orderTotalsReads>[2]
				) =>
					Effect.map(
						Effect.all(orderTotalsReads(as, direction, within, 'all'), {
							concurrency: 'unbounded'
						}),
						({ orders, lines }) => orderTotals(orders, lines, 'en')
					);
				expect(yield* summary('sales', until('2026-10-06', '2026-10-07'))).toMatchObject({
					orders: 2,
					quantity: [{ unit: 'MT', quantity: '0.020' }]
				});
				expect(yield* summary('purchasing', until('2026-10-06', '2026-10-07'))).toMatchObject({
					orders: 1,
					quantity: [{ unit: 'MT', quantity: '0.010' }]
				});
				const told = yield* tradeOf(
					as,
					{ ...days('2026-10-06', '2026-10-06'), direction: 'sales', basis: 'order' },
					'date'
				);
				expect(tradeTotals(told, 'en')).toMatchObject([
					{
						currency: 'SGD',
						orders: 2,
						net: '40.00',
						quantity: [{ unit: 'MT', quantity: '0.02' }]
					}
				]);
			})
	);

	test.effect(
		'an order is active, fulfilled or archived: one of the three, and all shows each',
		() =>
			Effect.gen(function* () {
				const t = yield* Trade;
				const as = yield* t.as(t.admin);
				const on = '2019-02-11';
				const write = draft(t, 'sales', undefined, on).pipe(Effect.map(({ order }) => order));
				const open = yield* write;
				const closed = yield* write;
				yield* kingdee(t, closed, 'issued', true);
				const voided = yield* write;
				yield* kingdee(t, voided, 'void', false);
				const delivered = yield* write;
				yield* kingdee(t, delivered, 'issued', false);
				yield* t.db.write({
					text: 'UPDATE orders SET open_line_count = 0, unreported_line_count = 0 WHERE id = $1',
					params: [delivered]
				});
				const archived = yield* write;
				committed(
					yield* as.update.orders([
						{ target: yield* t.target('orders', archived), set: { archived: true } }
					])
				).of('orders');
				const within = (scope: OrderScope) =>
					as.query
						.orders({
							name: 'row',
							where: { ...ordersIn[scope], ordered_on: { eq: PlainDate.unsafe(on) } },
							limit: 50
						})
						.pipe(Effect.map((orders) => orders.rows.map(({ id }) => id).toSorted()));
				// whoever reads orders without their prices lists them the same way
				const logistics = yield* t.as(t.member(['logistics']));
				for (const scope of orderScopes)
					yield* logistics.query.orders({
						name: 'logistics',
						where: ordersIn[scope],
						limit: 1,
						omit: ['owner', 'party', 'groups', 'lines', 'transactions', 'warehouse']
					});
				// the totals under the list count the orders it lists
				for (const scope of ['active', 'fulfilled', 'all'] as const) {
					const { orders, lines } = yield* Effect.all(
						orderTotalsReads(as, 'sales', until(on, '2019-02-12'), scope),
						{ concurrency: 'unbounded' }
					);
					expect(orderTotals(orders, lines, 'en').orders).toBe(
						{ active: 1, fulfilled: 2, all: 3 }[scope]
					);
				}
				expect(yield* within('active')).toEqual([open]);
				expect(yield* within('fulfilled')).toEqual([closed, delivered].toSorted());
				expect(yield* within('archived')).toEqual([voided, archived].toSorted());
				expect(yield* within('all')).toEqual(
					[open, closed, voided, delivered, archived].toSorted()
				);
			})
	);

	test.effect('every day counts each side whole, and its course goes by month', () =>
		Effect.gen(function* () {
			const t = yield* Trade;
			const as = yield* t.as(t.admin);
			const counted = (direction: 'sales' | 'purchasing') =>
				Effect.map(
					Effect.all(orderTotalsReads(as, direction, null, 'all'), { concurrency: 'unbounded' }),
					({ orders, lines }) => orderTotals(orders, lines, 'en').orders
				);
			const before = [yield* counted('sales'), yield* counted('purchasing')];
			for (const on of ['2019-03-14', '2019-03-20'])
				yield* confirm(t, (yield* draft(t, 'sales', undefined, on)).order);
			yield* confirm(t, (yield* draft(t, 'purchasing', undefined, '2019-03-20')).order);
			expect([yield* counted('sales'), yield* counted('purchasing')]).toEqual([
				(before[0] ?? 0) + 2,
				(before[1] ?? 0) + 1
			]);
			const course = yield* tradeOf(
				as,
				{ from: null, to: null, direction: 'sales', basis: 'order' },
				'date'
			);
			expect(
				shownGroups(course, 'date', 'all', 'en').filter(({ key }) => key.startsWith('2019-03'))
			).toMatchObject([{ key: '2019-03-01', orders: 2, net: '40.00' }]);
		})
	);

	test.effect(
		'the same orders count by model, customer, salesperson or day, and add up alike',
		() =>
			Effect.gen(function* () {
				const t = yield* Trade;
				const as = yield* t.as(t.admin);
				const seller = t.member(['sales']);
				const other = t.member(['sales']);
				const sell = Effect.fnUntraced(function* (owner: string, on: string) {
					const { order } = yield* draft(t, 'sales', fixtureId('sys_user', owner), on);
					yield* confirm(t, order);
				});
				yield* sell(other.id, '2026-10-12');
				yield* sell(seller.id, '2026-10-12');
				yield* sell(seller.id, '2026-10-13');
				// an order still being written here is in no report
				yield* draft(t, 'sales', undefined, '2026-10-13');
				const week = {
					...days('2026-10-12', '2026-10-18'),
					direction: 'sales',
					basis: 'order'
				} as const;
				const by = (group: TradeBy) =>
					Effect.map(tradeOf(as, week, group), (rows) =>
						shownGroups(rows, group, 'week', 'en').map((row) => [
							row.key,
							row.orders,
							row.quantity,
							row.net,
							row.share
						])
					);

				expect(yield* by('model')).toEqual([[PRODUCT, null, '0.03', '60.00', '100.0']]);
				expect(yield* by('party')).toEqual([[expect.any(String), 3, '0.03', '60.00', '100.0']]);
				// the most sold first
				expect((yield* by('staff')).map(([, ...rest]) => rest)).toEqual([
					[2, '0.02', '40.00', '66.7'],
					[1, '0.01', '20.00', '33.3']
				]);
				// days in their order
				expect(yield* by('date')).toEqual([
					['2026-10-12', 2, '0.02', '40.00', '66.7'],
					['2026-10-13', 1, '0.01', '20.00', '33.3']
				]);
			})
	);

	test.effect('a salesperson is told of their own orders only', () =>
		Effect.gen(function* () {
			const t = yield* Trade;
			const sales = t.member(['sales']);
			for (const owner of [fixtureId('sys_user', sales.id), undefined])
				yield* confirm(t, (yield* draft(t, 'sales', owner, '2026-10-08')).order);
			const day = {
				...days('2026-10-08', '2026-10-08'),
				direction: 'sales',
				basis: 'order'
			} as const;
			const told = (as: Effect.Success<ReturnType<typeof t.as>>) =>
				Effect.map(tradeOf(as, day, 'date'), (rows) => tradeTotals(rows, 'en')[0]?.orders);
			expect(yield* told(yield* t.as(sales))).toBe(1);
			expect(yield* told(yield* t.as(t.admin))).toBe(2);
		})
	);

	test.effect('what was invoiced of the orders and is not paid yet', () =>
		Effect.gen(function* () {
			const t = yield* Trade;
			const as = yield* t.as(t.admin);
			const sale = yield* draft(t, 'sales', undefined, '2026-08-03');
			yield* confirm(t, sale.order);
			yield* t.syncs.write(
				'account_entries.sync.kingdee',
				[
					// what Kingdee says is left of the invoice and of the credit note; money no invoice names is not the order's
					{ external_code: '1', kind: 'invoice', remaining: '16.80' },
					{ external_code: '2', kind: 'invoice', remaining: '-2.00' },
					{ external_code: '3', kind: 'receipt', remaining: '9.00' }
				].map((entry) => ({
					...entry,
					source: 'kingdee',
					direction: 'sales',
					party: CUSTOMER,
					order: entry.kind === 'invoice' ? sale.order : null,
					reference: entry.external_code,
					dated_on: '2026-09-01',
					currency: 'CNY',
					settlements: []
				}))
			);
			const august = {
				...days('2026-08-01', '2026-08-31'),
				direction: 'sales',
				basis: 'order',
				parties: null
			} as const;
			expect([...(yield* unpaidOfOrders(as, august).once)]).toEqual([
				['SGD', { currency: 'CNY', amount: '14.80' }]
			]);
		})
	);

	test.effect(
		'deliveries and invoices count by their own date, with their margin to whoever may read it',
		() =>
			Effect.gen(function* () {
				const t = yield* Trade;
				const as = yield* t.as(t.admin);
				const boss = t.member(['manager']);
				const sale = yield* draft(t, 'sales', undefined, '2026-07-01');
				yield* confirm(t, sale.order);
				const party = (yield* as.query.orders({
					name: 'row',
					where: { id: { eq: sale.order } },
					limit: 1
				})).rows[0]?.party;
				const line = (external_code: string, over: object = {}) => ({
					external_code,
					direction: 'sales',
					kind: 'delivery',
					reference: 'DO-1',
					dated_on: '2026-07-10',
					order: sale.order,
					order_line: sale.line,
					party: party ?? null,
					product: PRODUCT,
					unit: 'kg',
					quantity: '5000',
					currency: 'USD',
					net: '1000.00',
					tax: '90.00',
					cost_currency: 'CNY',
					cost: '6000.00',
					margin: '1500.00',
					...over
				});
				yield* businessRows(t, 'trade_lines', [
					line('delivery:1:1'),
					// sent back
					line('delivery:2:2', {
						dated_on: '2026-07-20',
						quantity: '-1000',
						net: '-200.00',
						cost: '-1200.00',
						margin: '-300.00'
					}),
					// Kingdee has not costed it yet
					line('delivery:3:3', {
						dated_on: '2026-07-21',
						cost_currency: null,
						cost: null,
						margin: null
					}),
					line('invoice:4:4', { kind: 'invoice', dated_on: '2026-08-02' }),
					// of no order here
					line('delivery:5:5', { order: null, order_line: null, net: null, tax: null }),
					line('receipt:6:6', {
						direction: 'purchasing',
						party: SUPPLIER,
						order: null,
						order_line: null,
						cost_currency: null,
						cost: null,
						margin: null
					})
				]);
				const july = (basis: TradeBasis, direction: 'sales' | 'purchasing' = 'sales') =>
					({ ...days('2026-07-01', '2026-07-31'), direction, basis, parties: null }) as const;
				const total = (rows: readonly TradeGroup[]) => tradeTotals(rows, 'en');
				expect(total(yield* tradeOf(as, july('delivery'), 'date'))).toMatchObject([
					{
						currency: 'USD',
						quantity: [{ unit: 'MT', quantity: '14' }],
						net: '1800.00',
						cost: '10800.00',
						cost_currency: 'CNY',
						margin: '2700.00',
						// over the goods whose cost is known
						margin_rate: '20.0'
					}
				]);
				expect(yield* linesWithoutCost(as, july('delivery')).once).toBe(1);
				expect(total(yield* tradeOf(as, july('invoice'), 'date'))).toEqual([]);
				expect(total(yield* tradeOf(as, july('delivery', 'purchasing'), 'date'))).toMatchObject([
					{ quantity: [{ quantity: '5' }], net: '1000.00', margin: null }
				]);
				// however they are counted they come to the same
				for (const by of ['party', 'model', 'staff'] as const)
					expect(total(yield* tradeOf(as, july('delivery'), by)), by).toMatchObject([
						{ net: '1800.00', margin: '2700.00' }
					]);
				// a manager is told of every purchase and of their team's sales, this order being nobody's of theirs
				const manager = yield* t.as(boss);
				expect(total(yield* tradeOf(manager, july('delivery'), 'date'))).toEqual([]);
				expect(total(yield* tradeOf(manager, july('delivery', 'purchasing'), 'date'))).toHaveLength(
					1
				);
				// a salesperson never reads a cost
				const seller = yield* t.as(t.member(['sales']));
				expect((yield* Effect.exit(seller.query.trade_lines({ name: 'row', limit: 1 })))._tag).toBe(
					'Failure'
				);
			})
	);

	test.effect('the related parties and the rest share a period, told by each party itself', () =>
		Effect.gen(function* () {
			const t = yield* Trade;
			const as = yield* t.as(t.admin);
			yield* t.db.write({
				text: 'UPDATE parties SET related_party = true WHERE id = $1',
				params: [CUSTOMER]
			});
			const line = (external_code: string, party: string | null, net: string) => ({
				external_code,
				direction: 'sales',
				kind: 'delivery',
				reference: 'DO-R',
				dated_on: '2026-05-10',
				order: null,
				order_line: null,
				party,
				product: PRODUCT,
				unit: 'kg',
				quantity: '1000',
				currency: 'USD',
				net,
				tax: '0.00',
				cost_currency: null,
				cost: null,
				margin: null
			});
			yield* businessRows(t, 'trade_lines', [
				line('delivery:r:1', CUSTOMER, '100.00'),
				line('delivery:r:2', SUPPLIER, '20.00'),
				line('delivery:r:3', null, '3.00')
			]);
			const net = (parties: 'related' | 'third' | null) => {
				const may = {
					...days('2026-05-01', '2026-05-31'),
					direction: 'sales',
					basis: 'delivery',
					parties
				} as const;
				return Effect.map(tradeGroups(as, may, 'date').once, (rows) =>
					tradeTotals(rows, 'en').map((row) => row.net)
				);
			};
			expect(yield* net('related')).toEqual(['100.00']);
			// a party not marked related, and a line of none, are the rest
			expect(yield* net('third')).toEqual(['23.00']);
			expect(yield* net(null)).toEqual(['123.00']);
		})
	);
});

it('a year shows its months, an amount never crosses currencies, and nothing prints raw digits', () => {
	const row = (key: string, over: Partial<TradeGroup> = {}): TradeGroup => ({
		key,
		name: key,
		party: null,
		product: null,
		currency: 'CNY',
		unit: 'KG',
		quantity: '1000',
		net: '100.00',
		orders: 1,
		cost: null,
		cost_currency: null,
		margin: null,
		...over
	});
	const rows = [
		row('2026-01-31'),
		row('2026-01-02', { net: '200.00', cost: '190.00', cost_currency: 'CNY', margin: '10.00' }),
		row('2026-02-01', { net: '33.33' }),
		row('2026-01-05', { currency: 'USD', net: '7.00' })
	];
	const told = (step: 'month' | 'year') =>
		shownGroups(rows, 'date', step, 'en').map((shown) => [
			shown.key,
			shown.currency,
			shown.orders,
			shown.net,
			shown.share,
			shown.margin_rate
		]);
	expect(told('year')).toEqual([
		['2026-01-01', 'CNY', 2, '300.00', '90.0', '5.0'],
		['2026-01-01', 'USD', 1, '7.00', '100.0', null],
		['2026-02-01', 'CNY', 1, '33.33', '10.0', null]
	]);
	expect(told('month').map(([key]) => key)).toEqual([
		'2026-01-02',
		'2026-01-05',
		'2026-01-31',
		'2026-02-01'
	]);
	// the larger currency first
	expect(tradeTotals(rows, 'en').map(({ currency, net }) => [currency, net])).toEqual([
		['CNY', '333.33'],
		['USD', '7.00']
	]);
});
