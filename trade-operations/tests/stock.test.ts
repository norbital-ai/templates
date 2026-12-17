import { Instant, PlainDate } from '@norbital-ai/fuselage';
import { Effect } from 'effect';
import { expect, it as test, layer } from '@effect/vitest';

import {
	averageLotCost,
	estimateFifoCost,
	inventoryCost,
	inventoryCostRead,
	purchaseLotCostRead
} from '../src/lib/lot-cost.js';
import { feeds } from '../src/integration/kingdee/connection-status.js';
import {
	salesStockAvailabilityRead,
	stockAvailability
} from '../src/app/operations/warehouse/stock-availability.js';
import { firstRow, fixtureId, sameDecimal } from './test-runtime.js';
import { shared, Trade, PRODUCT } from './kit.js';
import { businessRows } from './business-source.js';
import { inventoryCostOf, stockOf } from './reads.js';
layer(shared(), { excludeTestServices: true })('stock on a workspace', (it) => {
	it.effect(
		'floor warning compares remaining lot cost in matching units and currency, excluding tax',
		() =>
			Effect.gen(function* () {
				const t = yield* Trade;
				yield* businessRows(t, 'stock_snapshots', [
					{
						external_code: 'floor-cost-lot',
						product_code: 'RESIN-A',
						warehouse_code: 'WEST',
						lot_number: 'WARN-LOT',
						currency: 'SGD',
						unit: 'kg',
						on_hand: '10',
						unit_cost: '1.5',
						as_of: '2026-10-12T00:00:00Z'
					}
				]);
				const as = yield* t.as(t.member(['configuration']));
				const input = {
					product: PRODUCT,
					unit: 'kg',
					currency: 'SGD',
					price: '1.60',
					tax_inclusive: true,
					tax_rate: '9'
				} satisfies Parameters<typeof inventoryCostOf>[1];
				expect(yield* inventoryCostOf(as, input)).toMatchObject({ below: true });
				expect(yield* inventoryCostOf(as, { ...input, price: '1.635' })).toMatchObject({
					below: false
				});
				expect(yield* inventoryCostOf(as, { ...input, unit: '吨', price: '1600' })).toMatchObject({
					below: true
				});
				expect(yield* inventoryCostOf(as, { ...input, unit: '吨', price: '1635' })).toMatchObject({
					below: false
				});
				expect(yield* inventoryCostOf(as, { ...input, currency: 'USD' })).toMatchObject({
					below: false,
					average: null
				});
			})
	);
});
test('average inventory cost weights remaining lots and converts compatible mass units', () => {
	const base = { product: 'resin', unit: 'kg', currency: 'SGD', on_hand: '10', unit_cost: '2' };
	const rows = [
		base,
		{ ...base, on_hand: '30', unit_cost: '4' },
		{ ...base, on_hand: '0', unit_cost: '99' },
		{ ...base, currency: 'USD', unit_cost: '99' }
	];
	expect(sameDecimal(averageLotCost(rows, 'resin', 'kg', 'SGD'), '3.5')).toBe(true);
	expect(sameDecimal(averageLotCost(rows, 'resin', '吨', 'SGD'), '3500')).toBe(true);
	expect(averageLotCost([...rows, { ...base, unit_cost: null }], 'resin', 'kg', 'SGD')).toBeNull();
	expect(averageLotCost(rows, 'resin', 'box', 'SGD')).toBeNull();
	expect(averageLotCost([...rows, { ...base, unit: null }], 'resin', 'kg', 'SGD')).toBeNull();
});

test('FIFO lot cost converts kg stock and receipt lots into tonne requests', () => {
	const result = estimateFifoCost(
		[
			{
				product: 'resin',
				source: 'kingdee',
				warehouse: 'wh-1',
				lot_number: 'LOT-1',
				unit: 'KG',
				on_hand: '2000'
			}
		],
		{
			id: fixtureId('source_lot_costs', '019b76dc-0000-7000-8000-000000000001'),
			currency: 'CNY',
			observed_at: Instant.make('2026-11-22T08:00:00Z'),
			entries: [
				{
					product_code: '4912',
					lot_number: 'LOT-1',
					unit: 'KG',
					received_qty: '5000',
					unit_cost: '12.5',
					received_on: PlainDate.make('2026-11-01')
				}
			]
		},
		{
			product: 'resin',
			productCode: '4912',
			source: 'kingdee',
			warehouses: ['wh-1'],
			quantity: '1.5',
			unit: '吨',
			currency: 'CNY',
			as_of: '2026-11-22T08:10:00Z',
			confirmed: { stock: '2026-11-22T08:05:00Z', lots: '2026-11-22T08:05:00Z' }
		}
	);
	expect(result).not.toBeNull();
	expect(sameDecimal(result?.unit_cost, '12500')).toBe(true);
	expect(sameDecimal(result?.total, '18750')).toBe(true);
});

layer(shared(), { excludeTestServices: true })('stock availability per-region units', (it) => {
	it.effect(
		'stockAvailability computes unit compatibility per region and preserves product unit on zero-lot regions',
		() =>
			Effect.gen(function* () {
				const t = yield* Trade;
				const as = yield* t.as(t.admin);
				yield* businessRows(t, 'warehouses', [
					{
						external_code: 'EAST-REG',
						source_number: 'WH-EAST',
						name: 'East WH',
						group_code: 'EAST',
						group_name: 'East Region',
						active: true,
						source_updated_at: '2026-11-22T08:00:00Z'
					},
					{
						external_code: 'WEST-REG',
						source_number: 'WH-WEST',
						name: 'West WH',
						group_code: 'WEST-ONLY',
						active: true,
						source_updated_at: '2026-11-22T08:00:00Z'
					}
				]);
				yield* businessRows(t, 'stock_snapshots', [
					{
						external_code: 'east-lot-1',
						product_code: 'RESIN-A',
						warehouse_code: 'EAST-REG',
						lot_number: 'LOT-E',
						currency: 'SGD',
						unit: 'kg',
						on_hand: '100',
						unit_cost: '2',
						as_of: '2026-11-22T08:05:00Z'
					}
				]);
				const whs = (yield* as.query({
					warehouses: { where: { external_code: { in: ['EAST-REG', 'WEST-REG'] } } }
				})).warehouses.rows;
				const whEast = whs.find((w) => w.external_code === 'EAST-REG');
				const whWest = whs.find((w) => w.external_code === 'WEST-REG');
				if (!whEast || !whWest) throw new Error('Expected test warehouses');
				yield* t.syncs.write('source_stock_commitments.sync.kingdee', [
					{
						$id: 'commitments',
						source: 'kingdee',
						observed_at: '2026-11-22T08:05:00Z',
						entries: [
							{
								product_code: 'RESIN-A',
								warehouse: whEast.id,
								direction: 'out',
								unit: 'kg',
								quantity: '30',
								orders: [
									{
										reference: 'SEORD0001',
										order_id: null,
										delivery_on: '2026-11-22',
										quantity: '30'
									}
								]
							},
							{
								product_code: 'RESIN-A',
								warehouse: whWest.id,
								direction: 'out',
								unit: 'box',
								quantity: '5',
								orders: [
									{
										reference: 'SEORD0002',
										order_id: null,
										delivery_on: '2026-11-22',
										quantity: '5'
									}
								]
							},
							{
								product_code: 'RESIN-A',
								warehouse: null,
								direction: 'in',
								unit: 'kg',
								quantity: '12',
								orders: [
									{
										reference: 'POORD0001',
										order_id: null,
										delivery_on: '2026-11-23',
										quantity: '12'
									}
								]
							}
						]
					}
				]);
				const observed = '2026-11-22T08:05:00Z';
				yield* t.db.write({
					text: "UPDATE sys_integration SET status = status || jsonb_build_object('observed',$1::jsonb) WHERE integration = 'kingdee'",
					params: [JSON.stringify({ [feeds.stock]: observed, [feeds.commitments]: observed })]
				});
				const answer = yield* stockOf(as);
				const rows = stockAvailability(answer, {
					today: PlainDate.make('2026-11-22'),
					now: Date.parse('2026-11-22T08:10:00Z')
				});
				const product = rows.find((r) => r.$id === PRODUCT);
				const named = (region: string | null) =>
					product?.regions.find((part) => part.region === region);
				// a unit that does not convert in one region leaves the others known, and the whole unknown
				expect(named('East Region')).toMatchObject({
					unit: 'kg',
					actual: '100',
					sales_in_window: '30',
					purchases_in_window: '0',
					on_hand: '70',
					short_from: null,
					lines: [{ orderNumber: 'SEORD0001', direction: 'sales', openQty: '30' }]
				});
				expect(named('WEST-ONLY')).toMatchObject({ unit: 'kg / box', actual: '0', on_hand: null });
				expect(named(null)).toMatchObject({
					on_hand: '12',
					lines: [{ orderNumber: 'POORD0001', direction: 'purchasing', openQty: '12' }]
				});
				expect(product).toMatchObject({ actual: '100', on_hand: null, stock_fresh: true });
			})
	);
});

layer(shared(), { excludeTestServices: true })('purchase lot cost warnings', (it) => {
	it.effect(
		'flags pricing floors below Kingdee source_lot_costs when stock_snapshots.unit_cost is null, and hides costs from sales',
		() =>
			Effect.gen(function* () {
				const t = yield* Trade;
				const admin = yield* t.as(t.admin);
				const kingdeeId = fixtureId('sys_integration', 'kingdee');
				yield* businessRows(t, 'stock_snapshots', [
					{
						external_code: 'kd-lot-1',
						product_code: 'RESIN-A',
						warehouse_code: 'WEST',
						lot_number: 'KD-LOT-1',
						currency: null,
						unit: 'kg',
						on_hand: '100',
						unit_cost: null,
						as_of: '2026-11-22T08:00:00Z'
					},
					{
						external_code: 'kd-lot-2',
						product_code: 'RESIN-A',
						warehouse_code: 'WEST',
						lot_number: 'KD-LOT-2',
						currency: null,
						unit: 'kg',
						on_hand: '300',
						unit_cost: null,
						as_of: '2026-11-22T08:00:00Z'
					}
				]);
				// Weighted average = (100 * 10 + 300 * 14) / 400 = 5200 / 400 = 13 SGD/kg (13000 SGD/t)
				yield* t.syncs.write('source_lot_costs.sync.kingdee', [
					{
						$id: 'lot-costs',
						source: 'kingdee',
						currency: 'SGD',
						observed_at: '2026-11-22T08:00:00Z',
						entries: [
							{
								product_code: 'RESIN-A',
								lot_number: 'KD-LOT-1',
								unit: 'kg',
								received_qty: '500',
								unit_cost: '10',
								received_on: '2026-10-01'
							},
							{
								product_code: 'RESIN-A',
								lot_number: 'KD-LOT-2',
								unit: '吨',
								received_qty: '1',
								unit_cost: '14000',
								received_on: '2026-11-01'
							}
						]
					}
				]);
				const purchase = firstRow(
					(yield* admin.query(purchaseLotCostRead(kingdeeId))).source_lot_costs.rows
				);

				// 1. Pricing floor warning resolves Kingdee purchase lot costs across kg and 吨
				const floorLots = yield* admin.query(inventoryCostRead(PRODUCT));
				const belowFloor = inventoryCost(
					floorLots,
					{
						product: PRODUCT,
						unit: 'kg',
						currency: 'SGD',
						price: '12.50',
						tax_inclusive: false,
						tax_rate: '0'
					},
					purchase
				);
				expect(belowFloor.below).toBe(true);
				expect(sameDecimal(belowFloor.average, '13')).toBe(true);
				const aboveFloor = inventoryCost(
					floorLots,
					{
						product: PRODUCT,
						unit: '吨',
						currency: 'SGD',
						price: '13500',
						tax_inclusive: false,
						tax_rate: '0'
					},
					purchase
				);
				expect(aboveFloor.below).toBe(false);

				// 2. Salesperson reads stock availability without cost fields and cannot read source_lot_costs or default stock_snapshots
				const repAId = fixtureId('sys_user', '019b76dc-aaaa-7000-8000-000000000001');
				const repA = yield* t.as(t.member(['sales'], { id: repAId }));
				const deniedLots = yield* Effect.exit(repA.query(purchaseLotCostRead(kingdeeId)));
				expect(deniedLots._tag).toBe('Failure');
				const deniedCosts = yield* Effect.exit(
					repA.query({ stock_snapshots: { fields: ['unit_cost'], limit: 1 } })
				);
				expect(deniedCosts._tag).toBe('Failure');
				const availability = yield* repA.query(salesStockAvailabilityRead);
				expect(availability.stock_snapshots.rows.length).toBeGreaterThan(0);
				expect(availability.stock_snapshots.rows[0]).not.toHaveProperty('unit_cost');
			})
	);
});
