import { Instant, PlainDate } from '@norbital-ai/fuselage';
import { Effect } from 'effect';
import { expect, it as test, layer } from '@effect/vitest';

import {
	averageLotCost,
	inventoryCost,
	inventoryReads,
	purchaseLotCostRead
} from '../src/lib/lot-cost.js';
import { feeds } from '../src/integration/kingdee/connection-status.js';
import { stockAvailability } from '../src/lib/stock-availability.js';
import { firstRow, fixtureId, sameDecimal } from './test-runtime.js';
import { shared, Trade, PRODUCT } from './kit.js';
import { businessRows } from './business-source.js';
import { stockOf } from './reads.js';
const lot = (lot_number: string, on_hand: string, unit: string | null = 'kg') => ({
	lot_number,
	on_hand,
	unit
});
/** The test pack's second product, Kingdee item 301. */
const KINGDEE_RESIN = fixtureId('products', '019b76dc-6168-7000-b506-247740f94219');
const cost = (lot_number: string, unit_cost: string, unit = 'kg') => ({
	lot_number,
	unit_cost,
	unit
});
test('average inventory cost weights remaining lots and converts compatible mass units', () => {
	const lots = [lot('A', '10'), lot('B', '30'), lot('GONE', '0')];
	const costs = [cost('A', '2'), cost('B', '4000', '吨')];
	expect(sameDecimal(averageLotCost(lots, costs, 'kg'), '3.5')).toBe(true);
	expect(sameDecimal(averageLotCost(lots, costs, '吨'), '3500')).toBe(true);
	// one lot of unknown cost, or counted in a unit that does not convert, leaves the whole unknown
	expect(averageLotCost([...lots, lot('C', '1')], costs, 'kg')).toBeNull();
	expect(averageLotCost([...lots, lot('A', '1', null)], costs, 'kg')).toBeNull();
	expect(averageLotCost(lots, costs, 'box')).toBeNull();
});

layer(shared(), { excludeTestServices: true })('stock availability and lot costs', (it) => {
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
						unit: 'kg',
						on_hand: '100',
						unit_cost: '2',
						as_of: '2026-11-22T08:05:00Z'
					}
				]);
				const whs = (yield* as.query.warehouses({
					name: 'row',
					where: { external_code: { in: ['EAST-REG', 'WEST-REG'] } }
				})).rows;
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
				const { products } = stockAvailability(answer, {
					today: PlainDate.make('2026-11-22'),
					now: Date.parse('2026-11-22T08:10:00Z')
				});
				const product = products.find((r) => r.$id === PRODUCT);
				const named = (region: string | null) =>
					product?.regions.find((part) => part.region === region);
				// a quantity that cannot be read in one region leaves the whole product unknown: its stock is still told,
				// and every delivery is still listed
				expect(product).toMatchObject({
					unit: 'kg / box',
					stock: '100',
					reserved: null,
					available: null,
					stock_fresh: true
				});
				expect(named('East Region')).toMatchObject({ stock: '100', available: null });
				expect(named('WEST-ONLY')).toMatchObject({ stock: '0', available: null });
				expect(
					product?.projection.deliveries.map(({ line, answer }) => [
						line.kind === 'order' ? line.orderNumber : 'others',
						answer.kind
					])
				).toEqual([
					['SEORD0001', 'unknown'],
					['SEORD0002', 'unknown']
				]);
				// the purchase Kingdee holds is read, and counted once the product can be told
				expect(
					product?.parts.lines.map((line) => (line.kind === 'order' ? line.orderNumber : 'others'))
				).toContain('POORD0001');
			})
	);

	// another product than the first test's, so neither reads the other's lots
	it.effect(
		'flags pricing floors below what the remaining lots cost, net of tax, and hides costs from sales',
		() =>
			Effect.gen(function* () {
				const t = yield* Trade;
				const admin = yield* t.as(t.admin);
				const kingdeeId = fixtureId('sys_integration', 'kingdee');
				yield* businessRows(t, 'stock_snapshots', [
					{
						external_code: 'kd-lot-1',
						product_code: '301',
						warehouse_code: 'WEST',
						lot_number: 'KD-LOT-1',
						unit: 'kg',
						on_hand: '100',
						as_of: '2026-11-22T08:00:00Z'
					},
					{
						external_code: 'kd-lot-2',
						product_code: '301',
						warehouse_code: 'WEST',
						lot_number: 'KD-LOT-2',
						unit: 'kg',
						on_hand: '300',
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
								product_code: '301',
								lot_number: 'KD-LOT-1',
								unit: 'kg',
								received_qty: '500',
								unit_cost: '10',
								received_on: '2026-10-01'
							},
							{
								product_code: '301',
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
					(yield* admin.query.source_lot_costs(purchaseLotCostRead(kingdeeId))).rows
				);

				// 1. Pricing floor warning resolves Kingdee purchase lot costs across kg and 吨
				const held = yield* Effect.all(inventoryReads(admin, KINGDEE_RESIN), {
					concurrency: 'unbounded'
				});
				const [resin, lots] = [held.products.rows[0], held.lots.rows];
				const belowFloor = inventoryCost(
					resin,
					lots,
					{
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
					resin,
					lots,
					{
						unit: '吨',
						currency: 'SGD',
						price: '13500',
						tax_inclusive: false,
						tax_rate: '0'
					},
					purchase
				);
				expect(aboveFloor.below).toBe(false);
				// 14.10 with 9% tax in it is 12.94 without, and a floor in another currency is not compared
				const floor = { unit: 'kg', currency: 'SGD', price: '14.10', tax_rate: '9' };
				expect(inventoryCost(resin, lots, { ...floor, tax_inclusive: true }, purchase).below).toBe(
					true
				);
				expect(inventoryCost(resin, lots, { ...floor, tax_inclusive: false }, purchase).below).toBe(
					false
				);
				expect(
					inventoryCost(resin, lots, { ...floor, currency: 'USD', tax_inclusive: true }, purchase)
				).toEqual({ below: false, average: null });

				// 2. A salesperson reads what is in stock, and not what it cost
				const repA = yield* t.as(t.member(['sales']));
				const deniedLots = yield* Effect.exit(
					repA.query.source_lot_costs(purchaseLotCostRead(kingdeeId))
				);
				expect(deniedLots._tag).toBe('Failure');
				const availability = yield* stockOf(repA);
				expect(availability.stock_snapshots.rows.length).toBeGreaterThan(0);
			})
	);
});
