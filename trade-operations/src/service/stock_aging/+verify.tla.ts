// Direct-import formal verification of `./+service.ts` (age bucket boundaries, lot valuation, holder conservation, missing price propagation).
import {
	DECIMAL_ZERO,
	PlainDate,
	addDecimal,
	cmpDecimal,
	parseDecimalUnsafe,
	type Id
} from '@norbital-ai/fuselage/pure';
import type { InstanceId } from '@norbital-ai/fuselage';
import { stockAgeOf, stockAgeTotals, stockAging, stockHeld, stockHolder } from './+service.ts';

type AgeSample = 'unknown' | '30' | '31' | '91' | '181';
type GroupBy = 'product' | 'warehouse';

const TODAY = PlainDate.make('2026-07-15');

let ageSample: AgeSample = '31';
let groupBy: GroupBy = 'product';
let allPriced = true;

export function setAgingCase(a: AgeSample, g: GroupBy, priced: boolean) {
	ageSample = a;
	groupBy = g;
	allPriced = priced;
}

const isTestId = <T extends string>(raw: string): raw is Id<T> => raw.length > 0;
const testId = <T extends string>(raw: string): Id<T> => {
	if (!isTestId<T>(raw)) throw new RangeError('Empty test id');
	return raw;
};

const isTestInstanceId = <D extends string>(raw: string): raw is InstanceId<D> => raw.length > 0;
const testInstanceId = <D extends string>(raw: string): InstanceId<D> => {
	if (!isTestInstanceId<D>(raw)) throw new RangeError('Empty test instance id');
	return raw;
};

/** Age bucketing is exact at boundaries, quantities conserve across buckets and holders, and missing lot price invalidates aggregate value. */
export function stockAgingBucketsAndConservationSound() {
	const days = ageSample === 'unknown' ? null : Number(ageSample);
	const expectedBucket =
		days === null
			? 'unknown'
			: days <= 30
				? '0_30'
				: days <= 90
					? '31_90'
					: days <= 180
						? '91_180'
						: 'over_180';
	if (stockAgeOf(days) !== expectedBucket) return false;

	const s1 = testInstanceId<'kingdee'>('s1');
	const p1 = testId<'products'>('p1');
	const w1 = testId<'warehouses'>('w1');
	const receivedOn = days === null ? null : PlainDate.addDays(TODAY, -days);
	const rows = stockAging(
		[
			{
				id: testId<'stock_snapshots'>('st1'),
				revision: 1,
				source: s1,
				lot_number: 'L1',
				on_hand: '2000',
				unit: 'kg',
				received_on: receivedOn,
				arrived_on: null,
				shipped_on: null,
				product: {
					id: p1,
					revision: 1,
					name: 'Resin A',
					external_code: 'P1',
					source_number: 'SKU-1'
				},
				warehouse: { id: w1, revision: 1, name: 'WH-1', group_code: 'EAST', group_name: 'East' }
			},
			{
				id: testId<'stock_snapshots'>('st2'),
				revision: 1,
				source: s1,
				lot_number: 'L2',
				on_hand: '1',
				unit: 't',
				received_on: PlainDate.addDays(TODAY, -10),
				arrived_on: null,
				shipped_on: null,
				product: {
					id: p1,
					revision: 1,
					name: 'Resin A',
					external_code: 'P1',
					source_number: 'SKU-1'
				},
				warehouse: { id: w1, revision: 1, name: 'WH-1', group_code: 'EAST', group_name: 'East' }
			}
		],
		[
			{
				source: s1,
				currency: 'CNY',
				entries: allPriced
					? [
							{
								product_code: 'P1',
								lot_number: 'L1',
								unit: 'kg',
								unit_cost: '5',
								received_on: TODAY,
								received_qty: '2000'
							},
							{
								product_code: 'P1',
								lot_number: 'L2',
								unit: 't',
								unit_cost: '6000',
								received_on: TODAY,
								received_qty: '1'
							}
						]
					: [
							{
								product_code: 'P1',
								lot_number: 'L1',
								unit: 'kg',
								unit_cost: '5',
								received_on: TODAY,
								received_qty: '2000'
							}
						]
			}
		],
		TODAY,
		'en'
	);
	if (rows.length !== 2) return false;
	const firstRow = rows[0];
	if (!firstRow || stockHolder(firstRow, groupBy) === '') return false;

	const held = stockHeld(rows, groupBy);
	const holder = held[0];
	if (held.length !== 1 || !holder) return false;
	if (holder.quantity !== '3.000' || holder.lots !== 2) return false;
	if (allPriced && holder.value !== '16000.00') return false;
	if (!allPriced && holder.value !== null) return false;

	const totals = stockAgeTotals(rows);
	const mt = totals.find((t) => t.unit === 'MT');
	if (!mt) return false;
	let sum = DECIMAL_ZERO;
	for (const g of mt.groups) sum = addDecimal(sum, parseDecimalUnsafe(g.quantity));
	return cmpDecimal(sum, parseDecimalUnsafe('3.000')) === 0;
}
