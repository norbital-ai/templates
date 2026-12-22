import { createHash } from 'node:crypto';
import { PlainDate } from '@norbital-ai/fuselage';
import { expect, it, layer } from '@effect/vitest';
import { Effect } from 'effect';
import { readLotDates } from '../src/integration/kingdee/lot-dates.js';
import {
	logisticsStockAgingRead,
	lotPricesRead,
	stockAgeOf,
	stockAgeTotals,
	stockAging,
	stockAgingRead,
	stockHeld,
	stockHolder
} from '../src/lib/stock-aging.js';
import { businessRows } from './business-source.js';
import { shared, Trade } from './kit.js';

const TODAY = PlainDate.make('2026-10-27');
const lot = (lot_number: string, on_hand: string, dates: Record<string, string> = {}) => ({
	external_code: lot_number,
	product_code: 'RESIN-A',
	warehouse_code: 'WEST',
	lot_number,
	currency: null,
	unit: 'KG',
	on_hand,
	as_of: '2026-10-27T00:00:00Z',
	...dates
});

it('each age group ends on its last day', () => {
	expect([0, 30, 31, 90, 91, 180, 181, null].map(stockAgeOf)).toEqual([
		'0_30',
		'0_30',
		'31_90',
		'31_90',
		'91_180',
		'91_180',
		'over_180',
		'unknown'
	]);
});

layer(shared(), { excludeTestServices: true })('inventory aging on a workspace', (it) => {
	it.effect(
		'adds up to the stock, oldest first, and shows its value only to people who see costs',
		() =>
			Effect.gen(function* () {
				const t = yield* Trade;
				yield* businessRows(t, 'stock_snapshots', [
					lot('NEW', '1500', { received_on: '2026-10-20', arrived_on: '2026-10-20' }),
					lot('MOVED', '2000.5', {
						received_on: '2026-04-01',
						arrived_on: '2026-10-25',
						shipped_on: '2026-09-30'
					}),
					lot('UNDATED', '1250'),
					lot('GONE', '0', { received_on: '2024-01-01' })
				]);
				yield* t.syncs.write('source_lot_costs.sync.kingdee', [
					{
						$id: 'lot-costs',
						source: 'kingdee',
						currency: 'CNY',
						observed_at: '2026-10-27T00:00:00Z',
						entries: [
							{
								product_code: 'RESIN-A',
								lot_number: 'MOVED',
								unit: '吨',
								received_qty: '5',
								unit_cost: '12000',
								received_on: '2026-04-01'
							}
						]
					}
				]);
				const finance = yield* t.as(t.member(['finance']));
				const { stock_snapshots } = yield* finance.query(stockAgingRead);
				const { source_lot_costs } = yield* finance.query(lotPricesRead);
				const rows = stockAging(stock_snapshots.rows, source_lot_costs.rows, TODAY, 'en');
				// age counts from the first receipt, not from the move two days ago
				expect(rows).toMatchObject([
					{
						lot_number: 'MOVED',
						quantity: '2.0005',
						unit: 'MT',
						days_held: 209,
						received_on: '2026-04-01',
						arrived_on: '2026-10-25',
						shipped_on: '2026-09-30',
						currency: 'CNY',
						value: '24006.00'
					},
					{ lot_number: 'NEW', quantity: '1.5', days_held: 7, shipped_on: null, value: null },
					{ lot_number: 'UNDATED', quantity: '1.25', days_held: null, value: null }
				]);
				expect(stockAgeTotals(rows)).toEqual([
					{
						unit: 'MT',
						groups: [
							{ age: '0_30', lots: 1, quantity: '1.500' },
							{ age: 'over_180', lots: 1, quantity: '2.001' },
							{ age: 'unknown', lots: 1, quantity: '1.250' }
						]
					}
				]);

				// held by the warehouse, the same stock adds up across its ages; one lot without a price leaves no value
				const [west, ...others] = stockHeld(rows, 'warehouse');
				expect(others).toEqual([]);
				expect(west).toMatchObject({
					unit: 'MT',
					lots: 3,
					quantity: '4.751',
					'0_30': '1.500',
					'31_90': null,
					'91_180': null,
					over_180: '2.001',
					unknown: '1.250',
					oldest: 209,
					value: null
				});
				expect(rows.every((row) => stockHolder(row, 'warehouse') === west?.key)).toBe(true);
				// two products: the most held first, and each value stands where all its lots have a price
				const two = rows.map((row) =>
					row.lot_number === 'MOVED' ? row : { ...row, product: 'RESIN-B', code: 'B' }
				);
				expect(stockHeld(two, 'product')).toMatchObject([
					{ name: 'RESIN-B', lots: 2, quantity: '2.750', value: null },
					{ lots: 1, quantity: '2.001', currency: 'CNY', value: '24006.00' }
				]);

				const sales = yield* t.as(t.member(['sales']));
				const logistics = yield* t.as(t.member(['logistics']));
				expect((yield* sales.query(stockAgingRead)).stock_snapshots.rows).toHaveLength(3);
				expect((yield* logistics.query(logisticsStockAgingRead)).stock_snapshots.rows).toHaveLength(
					3
				);
				for (const member of [sales, logistics])
					expect((yield* Effect.exit(member.query(lotPricesRead)))._tag).toBe('Failure');
			})
	);
});

it.effect(
	"gives each lot its warehouse's own arrival, and no dates to a lot without a document",
	() =>
		Effect.gen(function* () {
			const account = `${'a'.repeat(8)}-0000-0000-0000-${'0'.repeat(12)}`;
			const entries = JSON.stringify([
				{
					product_code: '7',
					lot_number: 'LOT-1 ',
					warehouse_code: '1',
					received_on: '2026-04-01',
					arrived_on: '2026-04-01',
					shipped_on: '2026-09-30'
				},
				{
					product_code: '7',
					lot_number: 'LOT-1 ',
					warehouse_code: '2',
					received_on: '2026-04-01',
					arrived_on: '2026-10-25',
					shipped_on: '2026-09-30'
				},
				{ product_code: '7', lot_number: 'LOT-2', warehouse_code: '1', shipped_on: '2026-09-30' }
			]);
			const datesOf = yield* readLotDates({
				configuration: { stockAvailabilityAccount: `${account}/${account}` },
				request: () =>
					Effect.succeed({
						rows: [
							{
								fingerprint: createHash('sha256').update(entries).digest('hex').toUpperCase(),
								oversized: false,
								entries,
								observed_at: '2026-10-27T00:00:00Z'
							}
						]
					})
			});
			expect(datesOf('7', 'LOT-1', '1').arrived_on).toBe('2026-04-01');
			expect(datesOf('7', 'LOT-1', '2')).toEqual({
				received_on: '2026-04-01',
				arrived_on: '2026-10-25',
				shipped_on: '2026-09-30'
			});
			expect(datesOf('7', 'LOT-2', '1')).toEqual({
				received_on: null,
				arrived_on: null,
				shipped_on: '2026-09-30'
			});
			expect(datesOf('7', null, '1').received_on).toBeNull();
		})
);
