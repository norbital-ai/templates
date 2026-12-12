import { Instant, PlainDate } from '@norbital-ai/fuselage';
import { Effect, Schema } from 'effect';
import { expect, it as test, layer } from '@effect/vitest';

import {
	averageLotCost,
	estimateFifoCost,
	inventoryCost,
	inventoryCostRead,
	purchaseLotCostRead
} from '../src/lib/lot-cost.js';
import {
	belowInventoryCost,
	quotationCostRead,
	quotationFifoCosts,
	quotationScopeRead
} from '../src/lib/quotation.js';
import { feeds } from '../src/integration/kingdee/connection-status.js';
import { stockAvailability } from '../src/app/operations/warehouse/stock-availability.js';
import { firstRow, fixtureId, sameDecimal } from './test-runtime.js';
import { committed, draft, shared, Trade, PRODUCT } from './kit.js';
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
								orders: [{ reference: 'SEORD0001', order_id: null, quantity: '30' }]
							},
							{
								product_code: 'RESIN-A',
								warehouse: whWest.id,
								direction: 'out',
								unit: 'box',
								quantity: '5'
							},
							{
								product_code: 'RESIN-A',
								warehouse: null,
								direction: 'in',
								unit: 'kg',
								quantity: '12',
								orders: [{ reference: 'POORD0001', order_id: null, quantity: '12' }]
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
				const rows = stockAvailability(answer, Date.parse('2026-11-22T08:10:00Z'));
				const east = rows.find((r) => r.region === 'East Region');
				const west = rows.find((r) => r.region === 'WEST-ONLY');
				const unassigned = rows.find((r) => r.region === null);
				// Region WEST-ONLY mismatch must NOT blank Region East's projected balance.
				expect(east).toMatchObject({
					region_code: 'EAST',
					active: true,
					unit: 'kg',
					on_hand: '100',
					promised_out: '30',
					projected: '70',
					promised_out_orders: [{ reference: 'SEORD0001', order_id: null, quantity: '30' }]
				});
				// Region WEST-ONLY has 0 lots (fallback to product.unit 'kg') vs 'box' commitment -> 'kg / box' and projected null.
				expect(west).toMatchObject({
					active: true,
					unit: 'kg / box',
					on_hand: '0',
					promised_out: '5',
					projected: null
				});
				expect(unassigned).toMatchObject({
					active: false,
					promised_in: '12',
					promised_in_orders: [{ reference: 'POORD0001', order_id: null, quantity: '12' }]
				});
			})
	);
});

layer(shared(), { excludeTestServices: true })('quotation FIFO mixed-unit queue', (it) => {
	it.effect(
		'quotationFifoCosts shares one FIFO lot queue across kg and t lines of the same product',
		() =>
			Effect.gen(function* () {
				const t = yield* Trade;
				const as = yield* t.as(t.admin);
				const warehouse = firstRow(
					(yield* as.query({
						warehouses: { where: { external_code: { eq: 'WEST' } }, limit: 1 }
					})).warehouses.rows
				);
				const own = yield* draft(t, 'sales', undefined, '2026-11-22', warehouse.id);
				committed(
					'order_lines',
					yield* as.act({
						'order_lines.update': [
							{
								target: yield* t.at('order_lines', own.line),
								set: { unit: 'kg', quantity: '500', unit_price: '12', tax_rate: '0' }
							}
						],
						'order_lines.create': [
							{
								order: own.order,
								product: PRODUCT,
								unit: 't',
								quantity: '1',
								unit_price: '16000',
								tax_rate: '0'
							}
						]
					})
				);
				yield* businessRows(t, 'stock_snapshots', [
					{
						external_code: 'fifo-lot-cheap',
						product_code: 'RESIN-A',
						warehouse_code: 'WEST',
						lot_number: 'LOT-CHEAP',
						currency: 'SGD',
						unit: 'kg',
						on_hand: '1000',
						unit_cost: '10',
						as_of: '2026-11-22T08:00:00Z'
					},
					{
						external_code: 'fifo-lot-dear',
						product_code: 'RESIN-A',
						warehouse_code: 'WEST',
						lot_number: 'LOT-DEAR',
						currency: 'SGD',
						unit: 'kg',
						on_hand: '2000',
						unit_cost: '20',
						as_of: '2026-11-22T08:00:00Z'
					}
				]);
				const scope = firstRow((yield* as.query(quotationScopeRead(own.order))).orders.rows);
				const baseAnswer = yield* as.query(quotationCostRead(scope));
				// Simulate a Kingdee-synced second line for the same SKU carrying unit 't' alongside a 'kg' line.
				const answer: Parameters<typeof quotationFifoCosts>[0] = {
					...baseAnswer,
					orders: {
						...baseAnswer.orders,
						rows: baseAnswer.orders.rows.map((o) => ({
							...o,
							lines: o.lines.map((l) => (l.id === own.line ? l : { ...l, unit: 't' }))
						}))
					}
				};
				const purchase: Parameters<typeof quotationFifoCosts>[1] = {
					id: fixtureId('source_lot_costs', 'lc-1'),
					currency: 'SGD',
					observed_at: Instant.make('2026-11-22T08:00:00Z'),
					entries: [
						{
							product_code: 'RESIN-A',
							lot_number: 'LOT-CHEAP',
							unit: 'kg',
							received_qty: '1000',
							unit_cost: '10',
							received_on: PlainDate.make('2026-10-01')
						},
						{
							product_code: 'RESIN-A',
							lot_number: 'LOT-DEAR',
							unit: 'kg',
							received_qty: '2000',
							unit_cost: '20',
							received_on: PlainDate.make('2026-11-01')
						}
					]
				};
				const results = quotationFifoCosts(answer, purchase, '2026-11-22T08:10:00Z', {
					active: true,
					status: {
						state: 'connected',
						databaseVerified: true,
						observed: {
							[feeds.stock]: '2026-11-22T08:05:00Z',
							[feeds.lotCosts]: '2026-11-22T08:04:00Z'
						}
					}
				});
				// Total demand = 500 kg + 1 t = 1500 kg (or 1.5 t) -> consumes 1000 kg @ 10 + 500 kg @ 20 = 20,000 (NOT 15,000!).
				expect(results).toHaveLength(1);
				expect(sameDecimal(results[0]?.quantity, results[0]?.unit === 't' ? '1.5' : '1500')).toBe(
					true
				);
				expect(sameDecimal(results[0]?.estimate?.total, '20000')).toBe(true);
				expect(results[0]?.below).toBe(false);
			})
	);
});

layer(shared(), { excludeTestServices: true })('purchase lot cost warnings', (it) => {
	it.effect(
		'flags quotes and pricing floors below Kingdee source_lot_costs when stock_snapshots.unit_cost is null, and warns sales without exposing figures',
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

				// 2. Quotation warning for manager (direct read + source_lot_costs) and for sales (via automation, never cost figures)
				const repAId = fixtureId('sys_user', '019b76dc-aaaa-7000-8000-000000000001');
				const repBId = fixtureId('sys_user', '019b76dc-bbbb-7000-8000-000000000002');
				const repA = yield* t.as(t.member(['sales'], { id: repAId }));
				const repB = yield* t.as(t.member(['sales'], { id: repBId }));
				const own = yield* draft(t, 'sales', repAId, '2026-11-22');
				committed(
					'order_lines',
					yield* admin.act({
						'order_lines.update': [
							{
								target: yield* t.at('order_lines', own.line),
								set: { quantity: '50', unit_price: '12', tax_rate: '0' }
							}
						]
					})
				);
				const scope = firstRow((yield* admin.query(quotationScopeRead(own.order))).orders.rows);
				const costAnswer = yield* admin.query(quotationCostRead(scope));
				expect(belowInventoryCost(costAnswer, purchase)).toEqual(['Resin A']);

				// Salesperson cannot read source_lot_costs directly
				const denied = yield* Effect.exit(repA.query(purchaseLotCostRead(kingdeeId)));
				expect(denied._tag).toBe('Failure');

				// Salesperson gets the product-name warning only on their own draft sales order
				const warning = yield* repA.run(
					'below_inventory_cost',
					{ order: own.order },
					Schema.Struct({ products: Schema.Array(Schema.String) })
				);
				expect(warning).toEqual({ products: ['Resin A'] });

				// Another salesperson cannot inspect repA's order
				const forbidden = yield* Effect.flip(
					repB.run(
						'below_inventory_cost',
						{ order: own.order },
						Schema.Struct({ products: Schema.Array(Schema.String) })
					)
				);
				expect(forbidden).toMatchObject({ _tag: 'ActRefused' });
			})
	);
});
