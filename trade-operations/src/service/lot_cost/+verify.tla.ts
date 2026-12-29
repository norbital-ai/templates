// Direct-import formal verification of `./+service.ts` (weighted-average lot cost, unit conversion, missing cost refusal, net floor comparison).
import { PlainDate, cmpDecimal, parseDecimalUnsafe, type Id } from '@norbital-ai/fuselage/pure';
import { averageLotCost, floorNetPrice, inventoryCost, purchaseLotCostRead } from './+service.ts';

type PriceLevel = '9000' | '10000' | '11300';
type LotCompleteness = 'complete' | 'missing_cost' | 'wrong_currency';

let priceLevel: PriceLevel = '11300';
let taxInclusive = true;
let lotState: LotCompleteness = 'complete';

export function setLotCostCase(p: PriceLevel, inc: boolean, state: LotCompleteness) {
	priceLevel = p;
	taxInclusive = inc;
	lotState = state;
}

const isTestId = <T extends string>(raw: string): raw is Id<T> => raw.length > 0;
const testId = <T extends string>(raw: string): Id<T> => {
	if (!isTestId<T>(raw)) throw new RangeError('Empty test id');
	return raw;
};

/** Weighted-average lot cost stays bounded between lot unit costs, returns null when incomplete, and floor comparison strips tax accurately. */
export function weightedAverageAndFloorComparisonSound() {
	const s1 = testId<'sys_integration'>('s1');
	const readSpec = purchaseLotCostRead(s1);
	if (readSpec.where.source.eq !== s1) return false;

	// Lot A: 1000 kg @ 8/kg (= 8000/t); Lot B: 1 t @ 12000/t -> weighted avg = 10000/t.
	const lots = [
		{ lot_number: 'L1', unit: 'kg', on_hand: '1000' },
		{ lot_number: 'L2', unit: 't', on_hand: '1' }
	];
	const recDay = PlainDate.make('2026-06-01');
	const entries =
		lotState === 'missing_cost'
			? [
					{
						product_code: 'SKU-1',
						lot_number: 'L1',
						unit: 'kg',
						unit_cost: '8',
						received_on: recDay,
						received_qty: '1000'
					}
				]
			: [
					{
						product_code: 'SKU-1',
						lot_number: 'L1',
						unit: 'kg',
						unit_cost: '8',
						received_on: recDay,
						received_qty: '1000'
					},
					{
						product_code: 'SKU-1',
						lot_number: 'L2',
						unit: 't',
						unit_cost: '12000',
						received_on: recDay,
						received_qty: '1'
					}
				];

	const avg = averageLotCost(lots, entries, 't');
	if (lotState === 'missing_cost') {
		if (avg !== null) return false;
	} else {
		if (avg === null || cmpDecimal(avg, parseDecimalUnsafe('10000')) !== 0) return false;
	}

	const net = floorNetPrice({ price: priceLevel, tax_inclusive: taxInclusive, tax_rate: '13' });
	const expectedNet =
		taxInclusive && priceLevel === '11300'
			? parseDecimalUnsafe('10000')
			: !taxInclusive
				? parseDecimalUnsafe(priceLevel)
				: null;
	if (expectedNet !== null && cmpDecimal(net, expectedNet) !== 0) return false;

	const check = inventoryCost(
		{ external_code: 'SKU-1' },
		lots,
		{
			unit: 't',
			currency: 'CNY',
			price: priceLevel,
			tax_inclusive: taxInclusive,
			tax_rate: '13'
		},
		{
			currency: lotState === 'wrong_currency' ? 'USD' : 'CNY',
			entries
		}
	);
	if (lotState !== 'complete') return !check.below && check.average === null;
	if (priceLevel === '9000') return check.below;
	if (priceLevel === '10000') return check.below === taxInclusive;
	return !check.below;
}
