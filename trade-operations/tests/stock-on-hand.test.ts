import { PlainDate, type Id } from '@norbital-ai/fuselage';
import { expect, it as test } from '@effect/vitest';
import { BigDecimal, Effect, Result } from 'effect';
import { stockAvailability } from '../src/app/operations/warehouse/stock-availability.js';
import { feeds } from '../src/integration/kingdee/connection-status.js';
import { assessSupply, formatQty, type OpenLine } from '../src/lib/stock-on-hand.js';
import { businessRows } from './business-source.js';
import { CUSTOMER, NET30, PRODUCT, SUPPLIER, committed, workspace, type T } from './kit.js';
import { stockOf } from './reads.js';
import { fixtureId } from './test-runtime.js';

const WEST = fixtureId('warehouses', '019b76dc-6d20-7000-9891-d6e4d7d9cd57');
const TODAY = PlainDate.make('2026-10-10');
const TOMORROW = PlainDate.make('2026-10-11');
const NEXT_WEEK = PlainDate.make('2026-10-17');
const LAST_WEEK = PlainDate.make('2026-10-03');
const NOW = '2026-10-10T00:00:00Z';
const notOnHand = { _tag: 'ActRefused', key: 'errors.not_on_hand' };

const stock = (t: T, on_hand: string) =>
	Effect.gen(function* () {
		yield* businessRows(t, 'stock_snapshots', [
			{
				external_code: 'lot-1',
				product_code: 'RESIN-A',
				warehouse_code: 'WEST',
				lot_number: 'LOT-1',
				currency: 'SGD',
				unit: 'kg',
				on_hand,
				unit_cost: '2',
				as_of: NOW
			}
		]);
		yield* t.db.write({
			text: "UPDATE sys_integration SET status = status || jsonb_build_object('observed',$1::jsonb) WHERE integration = 'kingdee'",
			params: [JSON.stringify({ [feeds.stock]: NOW, [feeds.commitments]: NOW })]
		});
	});
const item = (quantity: string, batch_sequence = 1) => ({
	batch_sequence,
	product: PRODUCT,
	quantity,
	unit_price: '4',
	tax_rate: '9'
});
/** An order of one batch holding one line. */
const orderOf = (
	quantity: string,
	due: PlainDate,
	over: { direction?: 'sales' | 'purchasing'; warehouse?: Id<'warehouses'> | null } = {}
) => {
	const { direction = 'sales', warehouse = WEST } = over;
	return {
		direction,
		party: direction === 'sales' ? CUSTOMER : SUPPLIER,
		warehouse,
		currency: 'SGD' as const,
		payment_terms: NET30,
		estimated_delivery_date: due,
		groups: [{ sequence: 1, estimated_delivery_date: due }],
		lines: [item(quantity)]
	};
};
const commercial = (t: T) => t.as(t.member(['manager'], { teams: ['commercial_managers'] }));
type Actor = Effect.Success<ReturnType<typeof commercial>>;
const place = (as: Actor, ...order: Parameters<typeof orderOf>) =>
	as
		.act({ 'orders.create': [orderOf(...order)] })
		.pipe(Effect.map((outcome) => committed('orders', outcome)));
/** The one batch and the one line of an order, each with the revision an edit names. */
const partsOf = (as: Actor, order: Id<'orders'>) =>
	Effect.gen(function* () {
		const { order_groups, order_lines } = yield* as.query({
			order_groups: { where: { order: { eq: order } }, fields: ['revision'] },
			order_lines: { where: { order: { eq: order } }, fields: ['revision'] }
		});
		const [group] = order_groups.rows;
		const [line] = order_lines.rows;
		if (!group || !line) throw new Error('Expected one batch and one line');
		return {
			group: { id: group.id, revision: group.revision },
			line: { id: line.id, revision: line.revision }
		};
	});
/** On hand in all regions together, and of what names no warehouse, as the inventory page shows it. */
const onHand = (t: T) =>
	Effect.gen(function* () {
		const product = stockAvailability(yield* stockOf(yield* t.as(t.admin)), {
			today: TODAY,
			now: Date.parse(NOW)
		}).find((row) => row.$id === PRODUCT);
		return {
			all: product?.on_hand,
			none: product?.regions.find((region) => region.region_key === null)?.on_hand
		};
	});
const setLinked = (t: T, order: Id<'orders'>) =>
	t.db.write({ text: 'UPDATE orders SET linked = true WHERE id = $1', params: [order] });

test.live('a sale is refused only when it lowers on hand and leaves it below zero', () =>
	Effect.gen(function* () {
		const t = yield* workspace();
		const as = yield* commercial(t);
		const region = Effect.map(onHand(t), ({ all }) => all);

		// nothing is known of the stock before its first read, so nothing is refused
		const unread = yield* place(as, '500', TOMORROW);
		yield* as.act({
			'orders.update': [{ target: yield* t.at('orders', unread), set: { archived: true } }]
		});

		yield* stock(t, '50');
		expect(
			yield* Effect.flip(as.act({ 'orders.create': [orderOf('60', TOMORROW)] }))
		).toMatchObject({ ...notOnHand, values: { on_hand: '0.05', short: '0.01', unit: 'MT' } });
		// two lines of one order are judged together
		expect(
			yield* Effect.flip(
				as.act({
					'orders.create': [{ ...orderOf('30', TOMORROW), lines: [item('30'), item('30')] }]
				})
			)
		).toMatchObject(notOnHand);
		const sold = yield* place(as, '40', TOMORROW);
		expect(yield* region).toBe('10');
		expect(
			yield* Effect.flip(
				as.act({
					'orders.update': [{ target: yield* t.at('orders', unread), set: { archived: false } }]
				})
			)
		).toMatchObject(notOnHand);

		// a batch moved into the window counts from then on, whether it was due later or is late
		for (const due of [NEXT_WEEK, LAST_WEEK]) {
			const order = yield* place(as, '60', due);
			const { group } = yield* partsOf(as, order);
			expect(yield* region).toBe('10');
			expect(
				yield* Effect.flip(
					as.act({
						'order_groups.update': [{ target: group, set: { estimated_delivery_date: TOMORROW } }]
					})
				)
			).toMatchObject({ ...notOnHand, field: 'estimated_delivery_date' });
		}

		// Kingdee's own figures are always taken, and a shortage may only be improved
		yield* stock(t, '20');
		expect(yield* region).toBe('-20');
		expect(yield* Effect.flip(as.act({ 'orders.create': [orderOf('5', TODAY)] }))).toMatchObject(
			notOnHand
		);
		yield* place(as, '60', NEXT_WEEK);
		const edit = (set: { quantity?: string; unit_price?: string }) =>
			Effect.gen(function* () {
				const { line } = yield* partsOf(as, sold);
				return yield* as.act({ 'order_lines.update': [{ target: line, set }] });
			});
		expect((yield* edit({ quantity: '35' })).kind).toBe('committed');
		expect((yield* edit({ unit_price: '5' })).kind).toBe('committed');
		expect(yield* region).toBe('-15');
		expect(yield* Effect.flip(edit({ quantity: '36' }))).toMatchObject(notOnHand);

		// a purchase is always saved, however it changes
		const bought = yield* place(as, '15', TOMORROW, { direction: 'purchasing' });
		yield* setLinked(t, bought);
		expect(yield* region).toBe('0');
		const { group } = yield* partsOf(as, bought);
		expect(
			(yield* as.act({
				'order_groups.update': [{ target: group, set: { estimated_delivery_date: NEXT_WEEK } }]
			})).kind
		).toBe('committed');
		expect(yield* region).toBe('-15');
	})
);

test.live('a save is judged by what it leaves as a whole', () =>
	Effect.gen(function* () {
		const t = yield* workspace();
		const as = yield* commercial(t);
		yield* stock(t, '10');
		const order = yield* place(as, '10', TOMORROW);
		const split = (first: string, second: string, due: PlainDate) =>
			Effect.gen(function* () {
				const { line } = yield* partsOf(as, order);
				return yield* as.act({
					'orders.update': [
						{
							target: yield* t.at('orders', order),
							set: {
								groups: { create: [{ sequence: 2, estimated_delivery_date: due }] },
								lines: {
									update: [{ target: line, set: { quantity: first } }],
									create: [item(second, 2)]
								}
							}
						}
					]
				});
			});
		// 4 tomorrow and 7 today is one more than the 10 in stock; 7 next week takes nothing from it
		expect(yield* Effect.flip(split('4', '7', TODAY))).toMatchObject(notOnHand);
		expect((yield* split('4', '6', TODAY)).kind).toBe('committed');
		expect(yield* onHand(t)).toMatchObject({ all: '0' });
	})
);

test.live(
	'a purchase counts once it is in Kingdee, and one without a warehouse covers any region',
	() =>
		Effect.gen(function* () {
			const t = yield* workspace();
			const as = yield* commercial(t);
			yield* stock(t, '10');
			const bought = yield* place(as, '30', TOMORROW, { direction: 'purchasing', warehouse: null });
			const sale = as.act({ 'orders.create': [orderOf('25', TOMORROW)] });
			expect(yield* Effect.flip(sale)).toMatchObject(notOnHand);
			yield* setLinked(t, bought);
			expect((yield* sale).kind).toBe('committed');
			expect(yield* onHand(t)).toMatchObject({ none: '30' });

			// 10 in stock and 30 arriving cover 40 in all, whichever warehouse a sale names, or none
			yield* place(as, '15', TODAY, { warehouse: null });
			expect(
				yield* Effect.flip(as.act({ 'orders.create': [orderOf('1', TODAY, { warehouse: null })] }))
			).toMatchObject(notOnHand);
		})
);

test.live('a sale counts while it waits for approval, and so does one only Kingdee holds', () =>
	Effect.gen(function* () {
		const t = yield* workspace();
		const as = yield* commercial(t);
		const seller = t.member(['sales'], { teams: ['sales'] });
		const sales = yield* t.as(seller);
		yield* stock(t, '50');
		const waiting = yield* sales.act({
			'orders.create': [{ ...orderOf('30', TOMORROW), owner: fixtureId('sys_user', seller.id) }]
		});
		if (waiting.kind !== 'pending_approval') throw new Error(JSON.stringify(waiting));
		expect(
			yield* Effect.flip(as.act({ 'orders.create': [orderOf('25', TOMORROW)] }))
		).toMatchObject(notOnHand);

		yield* t.syncs.write('source_stock_commitments.sync.kingdee', [
			{
				$id: 'commitments',
				source: 'kingdee',
				observed_at: NOW,
				entries: [
					{
						product_code: 'RESIN-A',
						warehouse: null,
						direction: 'out',
						unit: 'kg',
						quantity: '15',
						orders: [{ reference: 'SEORD1', order_id: null, delivery_on: TOMORROW, quantity: '15' }]
					}
				]
			}
		]);
		expect(
			yield* Effect.flip(as.act({ 'orders.create': [orderOf('10', TOMORROW)] }))
		).toMatchObject(notOnHand);

		// approving it takes nothing more: it has counted since it was saved
		yield* stock(t, '0');
		yield* as.approvals.decide(waiting.request_id, { decision: 'approve' });
		expect(yield* onHand(t)).toMatchObject({ none: '-15' });
	})
);

test.live(
	'sales saved at once each see the other: both stand if both fit, else one is refused',
	() =>
		Effect.gen(function* () {
			const t = yield* workspace();
			const as = yield* commercial(t);
			yield* stock(t, '50');
			const both = (quantity: string) => {
				const sale = Effect.result(as.act({ 'orders.create': [orderOf(quantity, TOMORROW)] }));
				return Effect.all([sale, sale], { concurrency: 2 });
			};
			expect((yield* both('10')).map(Result.isSuccess)).toEqual([true, true]);
			expect(yield* onHand(t)).toMatchObject({ all: '30' });
			const clash = yield* both('20');
			expect(clash.filter(Result.isSuccess)).toHaveLength(1);
			expect(clash.filter(Result.isFailure).map(({ failure }) => failure)).toMatchObject([
				notOnHand
			]);
			expect(yield* onHand(t)).toMatchObject({ all: '10' });
		})
);

test('the forecast looks forward from today and shows what is needed against what is available', () => {
	const line = (
		direction: OpenLine['direction'],
		openQty: string,
		date: string,
		over: Partial<OpenLine> = {}
	): OpenLine => ({
		lineId: `${direction}-${date}-${openQty}`,
		orderId: 'order',
		orderNumber: 'SO-1',
		direction,
		linked: true,
		ownerId: 'member',
		ownerName: null,
		batchLabel: 'B1',
		date: PlainDate.unsafe(date),
		openQty,
		unit: 'kg',
		createdAt: NOW,
		warehouseId: null,
		...over
	});
	const input = {
		today: TODAY,
		horizonDays: 14,
		historyDays: 3,
		actual: BigDecimal.fromStringUnsafe('40'),
		unit: 'kg',
		historyRows: [
			{ region_key: 'a', on_date: LAST_WEEK, closing_on_hand: '30', unit: 'kg' },
			{ region_key: 'b', on_date: PlainDate.make('2026-10-08'), closing_on_hand: '0.02', unit: 't' }
		],
		lines: [
			line('sales', '28', '2026-10-11'),
			line('sales', '20', '2026-10-14'),
			line('purchasing', '25', '2026-10-17'),
			line('sales', '10', '2026-10-21'),
			line('sales', '500', '2026-10-09'),
			line('purchasing', '70', '2026-10-09'),
			line('purchasing', '8', '2026-10-13', { linked: false })
		]
	};
	const supply = assessSupply(input);
	expect(formatQty(supply.salesInWindow)).toBe('28');
	expect(formatQty(supply.purchasesInWindow)).toBe('0');
	expect(formatQty(supply.onHand)).toBe('12');
	expect(supply.short).toMatchObject({ from: '2026-10-14' });
	expect(supply.short && formatQty(supply.short.most)).toBe('8');
	// 48 is needed by the 14th and 40 is there: 8 more until the purchase lands on the 17th
	expect(Object.values(supply.toBuy).map((quantity) => formatQty(quantity))).toEqual([
		'0',
		'8',
		'8'
	]);
	// a sale today that tomorrow's purchase covers is not a shortage, as On hand counts both
	const covered = assessSupply({
		...input,
		lines: [line('sales', '50', '2026-10-10'), line('purchasing', '10', '2026-10-11')]
	});
	expect([formatQty(covered.onHand), covered.short]).toEqual(['0', null]);
	expect(supply.movements.map(({ left }) => left && formatQty(left))).toEqual([
		'12',
		'-8',
		'17',
		'7'
	]);
	expect([supply.lateSales.length, supply.latePurchases.length]).toEqual([1, 1]);
	const at = (date: string) => supply.points.find((point) => point.date === date);
	// a balance is recorded when it changes, so each region's carries forward
	expect(supply.points.slice(0, 4).map(({ past }) => past)).toEqual([30, 50, 50, 40]);
	expect(at('2026-10-14')).toMatchObject({ past: null, needed: 48, available: 40 });
	expect(at('2026-10-17')).toMatchObject({ needed: 48, available: 65 });

	expect(assessSupply({ ...input, includeDraftPurchases: true }).short).toBeNull();
	// a unit that does not convert leaves the figure unknown rather than wrong
	expect(
		assessSupply({ ...input, lines: [line('sales', '1', '2026-10-11', { unit: 'box' })] }).known
	).toBe(false);
});
