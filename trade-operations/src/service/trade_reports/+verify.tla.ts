// Direct-import formal verification of `./+service.ts` (scope filters, group aggregation, totals, margin rate, shares, chunking).
import { PlainDate } from '@norbital-ai/fuselage/pure';
import {
	availableTradeBases,
	byMonth,
	chunkKeys,
	isBuyerOnly,
	linesWhere,
	makeTradeGroup,
	mapUnpaidEntries,
	orderCountLookup,
	ordersWhere,
	shownGroups,
	tradeTotals,
	type TradeBasis,
	type TradeBy,
	type TradeScope
} from './+service.ts';

type PartiesFilter = 'related' | 'third' | null;
type StepKind = 'month' | 'year' | 'all';

let basis: TradeBasis = 'invoice';
let parties: PartiesFilter = null;
let viewBy: TradeBy = 'party';
let stepKind: StepKind = 'month';

export function setFilterCase(b: TradeBasis, p: PartiesFilter) {
	basis = b;
	parties = p;
	viewBy = 'party';
	stepKind = 'month';
}

export function setViewCase(by: TradeBy, s: StepKind) {
	basis = 'invoice';
	parties = null;
	viewBy = by;
	stepKind = s;
}

/** Scope filters, group totals, monthly rollups, percentage shares, unpaid map, and key chunking stay exact. */
export function tradeReportFiltersAndAggregationsSound() {
	const chunks = chunkKeys(['a', 'b', 'a', 'c'], 2);
	if (chunks.length !== 2 || chunks[0]?.length !== 2 || chunks[1]?.length !== 1) return false;

	const scope: TradeScope = {
		direction: 'sales',
		basis,
		parties,
		from: PlainDate.unsafe('2026-06-01'),
		to: PlainDate.unsafe('2026-06-30')
	};
	const ow = ordersWhere(scope);
	const lw = linesWhere(scope);
	if (ow.direction.eq !== 'sales' || lw.kind.eq !== (basis === 'invoice' ? 'invoice' : 'delivery'))
		return false;

	const lookup = orderCountLookup(
		[{ key: { party: 'p1', currency: 'CNY' }, count: 3 }],
		(k) => k.party
	);
	if (lookup('p1', 'CNY') !== 3 || lookup('p2', 'CNY') !== null) return false;

	const unpaid = mapUnpaidEntries([
		{ key: { currency: 'CNY', 'order.currency': 'USD' }, sum: { remaining: '125.5' } }
	]);
	if (unpaid.get('USD')?.amount !== '125.50') return false;

	const g1 = makeTradeGroup(
		viewBy === 'date' ? '2026-06-10' : 'p1',
		viewBy === 'date' ? '2026-06-10' : 'Alpha',
		{ currency: 'CNY', unit: 'kg', cost_currency: 'CNY' },
		{ quantity: '1000', net: '300.00', cost: '200.00', margin: '100.00' },
		2
	);
	const g2 = makeTradeGroup(
		viewBy === 'date' ? '2026-06-20' : 'p2',
		viewBy === 'date' ? '2026-06-20' : 'Beta',
		{ currency: 'CNY', unit: 'kg', cost_currency: 'CNY' },
		{ quantity: '500', net: '100.00', cost: '80.00', margin: '20.00' },
		1
	);

	const totals = tradeTotals([g1, g2], 'en');
	const cny = totals[0];
	if (!cny || cny.net !== '400.00' || cny.orders !== 3 || cny.margin_rate !== '30.0') return false;
	if (cny.quantity[0]?.unit !== 'MT' || cny.quantity[0]?.quantity !== '1.5') return false;

	const collapsedMonth = byMonth(stepKind);
	if (collapsedMonth !== (stepKind === 'year' || stepKind === 'all')) return false;

	const buyerOnly = isBuyerOnly({
		isAdmin: false,
		policies: ['procurement'],
		hasPurchaseOrders: true
	});
	const buyerSalesBases = availableTradeBases(
		{
			isAdmin: false,
			policies: ['procurement'],
			hasPurchaseOrders: true,
			hasFullPricedOrders: true,
			hasTradeLines: true
		},
		'sales'
	);
	const buyerPurchBases = availableTradeBases(
		{
			isAdmin: false,
			policies: ['procurement'],
			hasPurchaseOrders: true,
			hasFullPricedOrders: false,
			hasTradeLines: true
		},
		'purchasing'
	);
	if (!buyerOnly || buyerSalesBases.length !== 0 || buyerPurchBases.length !== 3) return false;

	const shown = shownGroups([g1, g2], viewBy, stepKind, 'en');
	if (viewBy === 'date' && collapsedMonth) {
		return shown.length === 1 && shown[0]?.key === '2026-06-01' && shown[0]?.share === '100.0';
	}
	return shown.length === 2 && shown[0]?.share === '75.0' && shown[1]?.share === '25.0';
}
