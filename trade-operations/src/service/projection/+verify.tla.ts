// Direct-import formal verification of `./+service.ts` (per-warehouse stock projection conservation, zero fallback when no warehouse selected, past-only warehouse 0 balance, purchase coverage, impact monotonicity, order shortages, history & chart points).
import {
	DECIMAL_ZERO,
	PlainDate,
	cmpDecimal,
	parseDecimalUnsafe,
	subDecimal,
	type Id
} from '@norbital-ai/fuselage/pure';
import {
	closingOn,
	datedAhead,
	firstShort,
	impact,
	leftBy,
	movedAfter,
	orderShortages,
	project,
	supplyPoints,
	type OpenLine
} from './+service.ts';

type StockLevel = '0' | '5' | '10';
type PurchaseQty = '0' | '6';
type ReservedQty = '0' | '3';
type AheadMove = '0' | '2';

const TODAY = PlainDate.unsafe('2026-06-15');
const TOMORROW = PlainDate.unsafe('2026-06-16');
const YESTERDAY = PlainDate.unsafe('2026-06-14');
const WH1 = 'warehouse:w1';
const WH2 = 'warehouse:w2';
const WH_PAST = 'warehouse:w_past';

const isTestId = <T extends string>(raw: string): raw is Id<T> => raw.length > 0;
const testId = <T extends string>(raw: string): Id<T> => {
	if (!isTestId<T>(raw)) throw new RangeError(`Empty test id`);
	return raw;
};

let stockLevel: StockLevel = '5';
let purchaseQty: PurchaseQty = '6';
let reservedQty: ReservedQty = '0';
let aheadMove: AheadMove = '0';

export function setStockAndSupply(s: StockLevel, p: PurchaseQty) {
	stockLevel = s;
	purchaseQty = p;
}

export function setReserved(r: ReservedQty) {
	reservedQty = r;
	aheadMove = '0';
}

export function setAheadMove(a: AheadMove) {
	aheadMove = a;
	reservedQty = '0';
}

const makeLines = (po: PurchaseQty): readonly OpenLine[] => [
	{
		kind: 'order',
		lineId: 'so1',
		line: null,
		orderId: testId<'orders'>('ord-1'),
		orderNumber: 'SO-1',
		direction: 'sales',
		linked: true,
		ownerId: null,
		ownerName: null,
		batchLabel: '',
		date: TODAY,
		openQty: '6',
		reserved: reservedQty,
		unit: 't',
		orderedOn: TODAY,
		createdAt: '2026-06-15T01:00:00Z',
		regionKey: WH1,
		unaudited: false,
		held: false
	},
	{
		kind: 'order',
		lineId: 'so2',
		line: null,
		orderId: testId<'orders'>('ord-2'),
		orderNumber: 'SO-2',
		direction: 'sales',
		linked: true,
		ownerId: null,
		ownerName: null,
		batchLabel: '',
		date: TOMORROW,
		openQty: '4',
		reserved: '0',
		unit: 't',
		orderedOn: TODAY,
		createdAt: '2026-06-15T02:00:00Z',
		regionKey: WH1,
		unaudited: false,
		held: false
	},
	...(po === '0'
		? []
		: [
				{
					kind: 'order' as const,
					lineId: 'po1',
					line: null,
					orderId: null,
					orderNumber: 'PO-1',
					direction: 'purchasing' as const,
					linked: true,
					ownerId: null,
					ownerName: null,
					batchLabel: '',
					date: TOMORROW,
					openQty: po,
					reserved: '0',
					unit: 't',
					orderedOn: YESTERDAY,
					createdAt: '2026-06-14T01:00:00Z',
					regionKey: WH1,
					unaudited: false,
					held: false
				}
			])
];

/** Per-warehouse projection isolates warehouses, falls back to 0 when no warehouse is selected or past-only, conserves ahead-dated moves, and proves PO-removal impact monotonicity. */
export function projectionConservationAndImpactSound() {
	// Include huge surplus in WH2: it must NEVER cover any shortage in WH1 or an unassigned (null warehouse) order.
	const stock = new Map<string | null, ReturnType<typeof parseDecimalUnsafe>>([
		[WH1, parseDecimalUnsafe(stockLevel)],
		[WH2, parseDecimalUnsafe('500')]
	]);
	const tomorrowClosing = String(Number(stockLevel) + Number(aheadMove));
	const ahead = datedAhead(
		[
			{ region_key: WH1, on_date: TODAY, closing_on_hand: stockLevel, unit: 't' },
			{ region_key: WH1, on_date: TOMORROW, closing_on_hand: tomorrowClosing, unit: 't' }
		],
		't'
	);
	if (ahead === null) return false;
	const proj = project({
		today: TODAY,
		stock,
		unit: 't',
		lines: makeLines(purchaseQty),
		datedAhead: ahead
	});
	if (!proj.known || !proj.stocked) return false;

	const reg = proj.regions.find((r) => r.regionKey === WH1);
	if (!reg) return false;
	const expectedAvail = subDecimal(subDecimal(reg.stock, reg.reserved), reg.due);
	if (cmpDecimal(reg.available, expectedAvail) !== 0) return false;

	// Running totals across steps are monotone non-decreasing within WH1.
	for (let i = 1; i < reg.steps.length; i++) {
		const prev = reg.steps[i - 1];
		const curr = reg.steps[i];
		if (!prev || !curr) continue;
		if (cmpDecimal(curr.there, prev.there) < 0 || cmpDecimal(curr.wanted, prev.wanted) < 0)
			return false;
	}

	// Non-zero ahead-dated movement adjusts today's balance and settles on TOMORROW.
	const movedToday = movedAfter(proj, TODAY, WH1);
	const movedTomorrow = movedAfter(proj, TOMORROW, WH1);
	if (cmpDecimal(movedToday, parseDecimalUnsafe(aheadMove)) !== 0) return false;
	if (cmpDecimal(movedTomorrow, DECIMAL_ZERO) !== 0) return false;

	const leftTodayWh1 = leftBy(proj, TODAY, WH1);
	const leftTomorrowWh1 = leftBy(proj, TOMORROW, WH1);
	if (leftTodayWh1 === null || leftTomorrowWh1 === null) return false;
	const expectedLeftToday = Number(stockLevel) - 6 - Number(aheadMove);
	if (cmpDecimal(leftTodayWh1, parseDecimalUnsafe(String(expectedLeftToday))) !== 0) return false;

	const shortWh1 = firstShort(proj, WH1);
	const shortAny = firstShort(proj);
	if (cmpDecimal(leftTomorrowWh1, DECIMAL_ZERO) < 0 && (shortWh1 === null || shortAny === null))
		return false;

	// Verify WH2 surplus did NOT prevent shortage in WH1 when WH1 stock + PO < 10.
	const wh1SupplyTomorrow = Number(stockLevel) + Number(purchaseQty);
	if (wh1SupplyTomorrow < 10 && shortWh1 === null) return false;

	// Removing a purchase can never improve any delivery; when PO bridged a shortage, impact MUST report `worse`.
	const withoutPo =
		purchaseQty === '0'
			? proj
			: project({ today: TODAY, stock, unit: 't', lines: makeLines('0'), datedAhead: ahead });
	const diff = impact(proj, withoutPo);
	if (purchaseQty === '0' && diff.length !== 0) return false;
	if (purchaseQty === '6') {
		if (diff.length === 0) return false;
		const improved = diff.some(
			(d) =>
				d.was.left === null ||
				d.becomes.left === null ||
				cmpDecimal(d.becomes.left, d.was.left) > 0 ||
				(d.was.answer.kind === 'short' &&
					(d.becomes.answer.kind !== 'short' ||
						cmpDecimal(d.becomes.answer.by, d.was.answer.by) < 0))
		);
		if (improved) return false;
		if (wh1SupplyTomorrow >= 10 && Number(stockLevel) < 10 && !diff.some((d) => d.worse))
			return false;
	}

	// Past-only warehouse (absent from `proj.regions`) resolves to 0 on today/future days when projection is known.
	const pastWhToday = leftBy(proj, TODAY, WH_PAST);
	const pastWhTomorrow = leftBy(proj, TOMORROW, WH_PAST);
	if (
		pastWhToday === null ||
		pastWhTomorrow === null ||
		cmpDecimal(pastWhToday, DECIMAL_ZERO) !== 0 ||
		cmpDecimal(pastWhTomorrow, DECIMAL_ZERO) !== 0
	)
		return false;

	// Verify no-warehouse order strictly falls back to 0 stock (always short even with 500 MT in WH2!) and `orderShortages` matches.
	if (reservedQty === '0' && aheadMove === '0') {
		const noWhProj = project({
			today: TODAY,
			stock,
			unit: 't',
			lines: [
				{
					kind: 'order',
					lineId: 'so_no_wh',
					line: null,
					orderId: testId<'orders'>('ord-nowh'),
					orderNumber: 'SO-NOWH',
					direction: 'sales',
					linked: true,
					ownerId: null,
					ownerName: null,
					batchLabel: '',
					date: TODAY,
					openQty: '1',
					reserved: '0',
					unit: 't',
					orderedOn: TODAY,
					createdAt: '2026-06-15T03:00:00Z',
					regionKey: null,
					unaudited: false,
					held: false
				}
			]
		});
		const noWhDel = noWhProj.deliveries.find((d) => d.line.lineId === 'so_no_wh');
		if (
			!noWhDel ||
			noWhDel.answer.kind !== 'short' ||
			cmpDecimal(noWhDel.answer.by, parseDecimalUnsafe('1')) !== 0
		)
			return false;
		const shorts = orderShortages([
			{ product: 'Resin A', parts: { unit: 't' }, projection: proj },
			{ product: 'Resin B', parts: { unit: 't' }, projection: noWhProj }
		]);
		if (!shorts.has(testId<'orders'>('ord-nowh'))) return false;
		const so2Del = proj.deliveries.find((d) => d.line.lineId === 'so2');
		if (so2Del?.answer.kind === 'ok' && shorts.has(testId<'orders'>('ord-2'))) return false;
	}

	// Closing history & exact supplyPoints values across YESTERDAY, TODAY, TOMORROW (and past-only warehouse).
	const hist = [
		{
			region_key: WH1,
			on_date: PlainDate.unsafe('2026-06-01'),
			closing_on_hand: stockLevel,
			unit: 't'
		},
		{
			region_key: WH_PAST,
			on_date: PlainDate.unsafe('2026-06-01'),
			closing_on_hand: '3',
			unit: 't'
		}
	];
	const closed = closingOn(hist, YESTERDAY, {
		unit: 't',
		known_through: YESTERDAY,
		regionKey: WH1
	});
	if (closed === null || cmpDecimal(closed, parseDecimalUnsafe(stockLevel)) !== 0) return false;

	const pts = supplyPoints(proj, {
		today: TODAY,
		unit: 't',
		ahead: 1,
		back: 1,
		history: hist,
		known_through: YESTERDAY,
		regionKey: WH1
	});
	const [pYest, pToday, pTom] = pts;
	if (pts.length !== 3 || !pYest || !pToday || !pTom) return false;
	const stockNum = Number(stockLevel);
	const resNum = Number(reservedQty);
	const poNum = Number(purchaseQty);
	const moveNum = Number(aheadMove);
	if (
		pYest.date !== YESTERDAY ||
		pYest.past !== stockNum ||
		pYest.needed !== null ||
		pYest.available !== null
	)
		return false;
	if (
		pToday.date !== TODAY ||
		pToday.past !== stockNum - moveNum ||
		pToday.needed !== 6 - resNum ||
		pToday.available !== stockNum - resNum - moveNum
	)
		return false;
	if (
		pTom.date !== TOMORROW ||
		pTom.past !== null ||
		pTom.needed !== 10 - resNum ||
		pTom.available !== stockNum - resNum + poNum
	)
		return false;

	if (reservedQty === '0' && aheadMove === '0') {
		const pastPts = supplyPoints(proj, {
			today: TODAY,
			unit: 't',
			ahead: 1,
			back: 1,
			history: hist,
			known_through: YESTERDAY,
			regionKey: WH_PAST
		});
		const [ppYest, ppToday, ppTom] = pastPts;
		if (
			pastPts.length !== 3 ||
			ppYest?.past !== 3 ||
			ppToday?.past !== 0 ||
			ppToday?.available !== 0 ||
			ppToday?.needed !== 0 ||
			ppTom?.available !== 0 ||
			ppTom?.needed !== 0
		)
			return false;

		// Symmetric unaudited/unlinked SO & PO inclusion toggles.
		const mixedLines: readonly OpenLine[] = [
			{
				kind: 'order',
				lineId: 'so_unlinked',
				line: null,
				orderId: testId<'orders'>('ord-unlinked-so'),
				orderNumber: 'SO-DRAFT',
				direction: 'sales',
				linked: false,
				ownerId: null,
				ownerName: null,
				batchLabel: '',
				date: TOMORROW,
				openQty: '2',
				reserved: '0',
				unit: 't',
				orderedOn: TODAY,
				createdAt: '2026-06-15T04:00:00Z',
				regionKey: WH1,
				unaudited: false,
				held: false
			},
			{
				kind: 'order',
				lineId: 'so_unaudited',
				line: null,
				orderId: testId<'orders'>('ord-unaudited-so'),
				orderNumber: 'SO-UNAUD',
				direction: 'sales',
				linked: true,
				ownerId: null,
				ownerName: null,
				batchLabel: '',
				date: TOMORROW,
				openQty: '3',
				reserved: '0',
				unit: 't',
				orderedOn: TODAY,
				createdAt: '2026-06-15T05:00:00Z',
				regionKey: WH1,
				unaudited: true,
				held: false
			},
			{
				kind: 'order',
				lineId: 'po_unlinked',
				line: null,
				orderId: testId<'orders'>('ord-unlinked-po'),
				orderNumber: 'PO-DRAFT',
				direction: 'purchasing',
				linked: false,
				ownerId: null,
				ownerName: null,
				batchLabel: '',
				date: TOMORROW,
				openQty: '4',
				reserved: '0',
				unit: 't',
				orderedOn: TODAY,
				createdAt: '2026-06-15T04:00:00Z',
				regionKey: WH1,
				unaudited: false,
				held: false
			},
			{
				kind: 'order',
				lineId: 'po_unaudited',
				line: null,
				orderId: testId<'orders'>('ord-unaudited-po'),
				orderNumber: 'PO-UNAUD',
				direction: 'purchasing',
				linked: true,
				ownerId: null,
				ownerName: null,
				batchLabel: '',
				date: TOMORROW,
				openQty: '5',
				reserved: '0',
				unit: 't',
				orderedOn: TODAY,
				createdAt: '2026-06-15T05:00:00Z',
				regionKey: WH1,
				unaudited: true,
				held: false
			}
		];
		const noneOn = project({
			today: TODAY,
			stock,
			unit: 't',
			lines: mixedLines,
			includeUnauditedSales: false,
			includeUnauditedPurchases: false
		});
		const salesOnly = project({
			today: TODAY,
			stock,
			unit: 't',
			lines: mixedLines,
			includeUnauditedSales: true,
			includeUnauditedPurchases: false
		});
		const purchasesOnly = project({
			today: TODAY,
			stock,
			unit: 't',
			lines: mixedLines,
			includeUnauditedSales: false,
			includeUnauditedPurchases: true
		});
		const bothOn = project({
			today: TODAY,
			stock,
			unit: 't',
			lines: mixedLines,
			includeUnauditedSales: true,
			includeUnauditedPurchases: true
		});
		if (
			noneOn.deliveries.length !== 0 ||
			noneOn.arrivals.length !== 0 ||
			salesOnly.deliveries.length !== 2 ||
			salesOnly.arrivals.length !== 0 ||
			purchasesOnly.deliveries.length !== 0 ||
			purchasesOnly.arrivals.length !== 2 ||
			bothOn.deliveries.length !== 2 ||
			bothOn.arrivals.length !== 2
		)
			return false;
	}
	return true;
}
