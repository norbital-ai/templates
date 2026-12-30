// Direct-import formal verification of `./+service.ts` (tax-inclusive/exclusive pricing conservation, floor selection & guards, snapshot canonicalization).
import {
	PlainDate,
	addDecimal,
	cmpDecimal,
	parseDecimalUnsafe,
	type Id
} from '@norbital-ai/fuselage/pure';
import {
	canonicalJson,
	evaluateSalesLineFloor,
	floorFor,
	floorNetInUnit,
	floorsFor,
	price,
	quoteBelowFloor,
	scopedFloorBooks,
	scopedFloorClauses,
	snapshot,
	type Floor
} from './+service.ts';

type PriceText = '9.00' | '10.00' | '11.30';
type Direction = 'sales' | 'purchasing';

let taxInclusive = true;
let unitPrice: PriceText = '11.30';
let direction: Direction = 'sales';

export function setCommercialCase(inc: boolean, p: PriceText, dir: Direction) {
	taxInclusive = inc;
	unitPrice = p;
	direction = dir;
}

const isTestId = <T extends string>(raw: string): raw is Id<T> => raw.length > 0;
const testId = <T extends string>(raw: string): Id<T> => {
	if (!isTestId<T>(raw)) throw new RangeError('Empty test id');
	return raw;
};

/** Line pricing always conserves `net + tax === total` and agrees with tax-inclusive gross. */
export function pricingConservesNetPlusTax() {
	const res = price(
		{ currency: 'CNY', tax_inclusive: taxInclusive },
		{ quantity: '100', unit_price: unitPrice, discount_pct: '0', tax_rate: '13' }
	);
	const net = parseDecimalUnsafe(res.net);
	const tax = parseDecimalUnsafe(res.tax);
	const total = parseDecimalUnsafe(res.total);
	if (cmpDecimal(addDecimal(net, tax), total) !== 0) return false;

	const c1 = canonicalJson({ b: 1, a: 2 });
	const c2 = canonicalJson({ a: 2, b: 1 });
	if (c1 !== c2) return false;

	const snap = snapshot(
		{
			id: testId<'orders'>('o1'),
			direction,
			currency: 'CNY',
			tax_inclusive: taxInclusive,
			trade: { kind: 'domestic' },
			party_order_no: null,
			delivery_address: null,
			ordered_on: PlainDate.make('2026-06-15'),
			warehouse: null,
			estimated_delivery_date: null,
			payment_time: null,
			contract_remarks: null
		},
		{ name: 'Acme', external_code: 'C1', source_number: null },
		[],
		'1',
		3,
		{ payment_terms: 'Net 30', contact: { name: '', phone: '', email: '' } }
	);
	return snap.valid_until === PlainDate.make('2026-09-15') && snap.total === '0';
}

/** Pricing floor selection picks the newest effective floor for sales only, converts per-tonne to per-kg, and guards quotes accurately. */
export function floorEvaluationAndGuardsSound() {
	const p1 = testId<'products'>('p1');
	const floors: readonly Floor[] = [
		{
			product: p1,
			currency: 'CNY',
			group_code: 'EAST',
			effective_on: PlainDate.make('2026-01-01'),
			unit: 't',
			floor_net: '9000.00'
		},
		{
			product: p1,
			currency: 'CNY',
			group_code: 'EAST',
			effective_on: PlainDate.make('2026-06-01'),
			unit: 't',
			floor_net: '10000.00'
		},
		{
			product: p1,
			currency: 'CNY',
			group_code: 'EAST',
			effective_on: PlainDate.make('2026-07-01'),
			unit: 't',
			floor_net: '12000.00'
		}
	];
	const book = { groups: ['EAST'], products: [p1], floors };
	if (floorsFor(book, 'EAST', p1) !== floors || floorsFor(book, 'WEST', p1) !== null) return false;

	const picked = floorFor(
		{ direction, currency: 'CNY', ordered_on: '2026-06-15' },
		'EAST',
		{ product: p1 },
		floors
	);
	if (direction === 'purchasing') return picked === undefined;
	if (picked?.floor_net !== '10000.00') return false;
	const perKg = floorNetInUnit(picked, 'kg');
	if (perKg !== '10.00000000') return false;

	const evalRes = evaluateSalesLineFloor({
		order: {
			direction,
			currency: 'CNY',
			ordered_on: '2026-06-15',
			tax_inclusive: taxInclusive
		},
		groupCode: 'EAST',
		product: p1,
		unit: 'kg',
		unitPrice,
		discountPct: '0',
		taxRate: '13',
		floors
	});
	const directBelow = quoteBelowFloor(
		{ unit_price: unitPrice, discount_pct: '0', tax_rate: '13', floor_net: perKg },
		taxInclusive
	);
	if (evalRes.status !== (directBelow ? 'below' : 'met')) return false;
	const plan = scopedFloorBooks([
		{ currency: 'CNY', group_code: 'EAST', on: PlainDate.make('2026-06-01'), products: [p1] },
		{
			currency: 'CNY',
			group_code: 'EAST',
			on: taxInclusive ? PlainDate.make('2026-06-15') : PlainDate.make('2026-06-01'),
			products: [p1]
		}
	]);
	if (!plan || plan.books.length !== 1) return false;
	const clauses = scopedFloorClauses(
		[
			{
				key: { product: p1, currency: 'CNY', group_code: 'EAST' },
				max: { effective_on: PlainDate.make('2026-06-01') }
			}
		],
		plan.books,
		plan.from,
		plan.to
	);
	if (clauses.length !== (taxInclusive ? 2 : 1)) return false;
	// 11.30 inclusive of 13% VAT = 10.00 net -> meets 10.00 floor; 10.00 inclusive = 8.85 net -> below floor.
	if (taxInclusive && unitPrice === '11.30') return !directBelow;
	if (taxInclusive && unitPrice === '10.00') return directBelow;
	if (!taxInclusive && unitPrice === '10.00') return !directBelow;
	if (unitPrice === '9.00') return directBelow;
	return true;
}
