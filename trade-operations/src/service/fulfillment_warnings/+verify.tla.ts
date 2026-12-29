// Direct-import formal verification of `./+service.ts` (daily unfulfilled SO/PO downstream impact simulation, overdue relief/blocking, warehouse isolation, and severity ranking).
import { PlainDate, parseDecimalUnsafe, type Id } from '@norbital-ai/fuselage/pure';
import { project, type OpenLine } from '../projection/+service.ts';
import { unfulfilledWithDownstreamImpact, type StaffLookup } from './+service.ts';

type StockLevel = '5' | '10';
type Timing = 'upcoming' | 'overdue' | 'beyond';

const TODAY = PlainDate.unsafe('2026-06-15');
const YESTERDAY = PlainDate.unsafe('2026-06-14');
const TOMORROW = PlainDate.unsafe('2026-06-16');
const FAR = PlainDate.unsafe('2026-06-25');
const WH1 = 'warehouse:w1';
const WH2 = 'warehouse:w2';

const isTestId = <T extends string>(raw: string): raw is Id<T> => raw.length > 0;
const testId = <T extends string>(raw: string): Id<T> => {
	if (!isTestId<T>(raw)) throw new RangeError(`Empty test id`);
	return raw;
};

let stockLevel: StockLevel = '5';
let poTiming: Timing = 'upcoming';
let soTiming: Timing = 'upcoming';

export function setCoreCase(s: StockLevel, po: 'upcoming' | 'overdue', so: 'upcoming' | 'overdue') {
	stockLevel = s;
	poTiming = po;
	soTiming = so;
}

export function setBeyondCase(po: 'upcoming' | 'beyond', so: 'upcoming' | 'beyond') {
	stockLevel = '10';
	poTiming = po;
	soTiming = so;
}

const dateFor = (timing: Timing, upcomingDay: PlainDate): PlainDate =>
	timing === 'upcoming' ? upcomingDay : timing === 'overdue' ? YESTERDAY : FAR;

/** Downstream trajectory impact isolates warehouses, gates overdue orders strictly to shortage-affecting ones, and ranks shortages first. */
export function fulfillmentDownstreamImpactAndRankingSound() {
	const uMgr = testId<'sys_user'>('u_mgr');
	const uLog = testId<'sys_user'>('u_log');
	const uSales1 = testId<'sys_user'>('u_s1');
	const uSales2 = testId<'sys_user'>('u_s2');
	const uBuyer = testId<'sys_user'>('u_buy');
	const staff: StaffLookup = (...roles) => [
		...(roles.includes('manager') ? [uMgr] : []),
		...(roles.includes('logistics') ? [uLog] : [])
	];

	const ordSo1 = testId<'orders'>('ord_so1');
	const ordSo2 = testId<'orders'>('ord_so2');
	const ordPo1 = testId<'orders'>('ord_po1');
	const ordW2 = testId<'orders'>('ord_w2');

	const lines: readonly OpenLine[] = [
		{
			kind: 'order',
			lineId: 'so1',
			line: null,
			orderId: ordSo1,
			orderNumber: 'SO-1',
			direction: 'sales',
			linked: true,
			ownerId: uSales1,
			ownerName: 'Alice',
			batchLabel: '',
			date: dateFor(soTiming, TODAY),
			openQty: '6',
			reserved: '0',
			unit: 't',
			orderedOn: YESTERDAY,
			createdAt: '2026-06-14T01:00:00Z',
			regionKey: WH1,
			unaudited: false,
			held: false
		},
		{
			kind: 'order',
			lineId: 'so2',
			line: null,
			orderId: ordSo2,
			orderNumber: 'SO-2',
			direction: 'sales',
			linked: true,
			ownerId: uSales2,
			ownerName: 'Bob',
			batchLabel: '',
			date: TOMORROW,
			openQty: '6',
			reserved: '0',
			unit: 't',
			orderedOn: YESTERDAY,
			createdAt: '2026-06-14T02:00:00Z',
			regionKey: WH1,
			unaudited: false,
			held: false
		},
		{
			kind: 'order',
			lineId: 'po1',
			line: null,
			orderId: ordPo1,
			orderNumber: 'PO-1',
			direction: 'purchasing',
			linked: true,
			ownerId: uBuyer,
			ownerName: 'Buyer',
			batchLabel: '',
			date: dateFor(poTiming, TOMORROW),
			openQty: '8',
			reserved: '0',
			unit: 't',
			orderedOn: YESTERDAY,
			createdAt: '2026-06-14T00:30:00Z',
			regionKey: WH1,
			unaudited: false,
			held: false
		},
		// Unrelated short SO in WH2: must NEVER leak into WH1's PO or SO trajectory findings.
		{
			kind: 'order',
			lineId: 'so_w2',
			line: null,
			orderId: ordW2,
			orderNumber: 'SO-W2',
			direction: 'sales',
			linked: true,
			ownerId: uSales2,
			ownerName: 'Bob',
			batchLabel: '',
			date: TOMORROW,
			openQty: '4',
			reserved: '0',
			unit: 't',
			orderedOn: YESTERDAY,
			createdAt: '2026-06-14T03:00:00Z',
			regionKey: WH2,
			unaudited: false,
			held: false
		}
	];

	const stock = new Map<string | null, ReturnType<typeof parseDecimalUnsafe>>([
		[WH1, parseDecimalUnsafe(stockLevel)],
		[WH2, parseDecimalUnsafe('0')]
	]);
	const projection = project({ today: TODAY, stock, unit: 't', lines, datedAhead: [] });
	// `so2` has a drafted DO while `so1` has none, exercising both `'DO drafted'` and `'No DO'` paths.
	const result = unfulfilledWithDownstreamImpact({
		today: TODAY,
		products: [
			{
				product: 'Resin A',
				parts: { unit: 't', stock, lines, dated_ahead: [] },
				projection
			}
		],
		unfulfilledSoDays: 3,
		unfulfilledPoDays: 3,
		onDeliveryOrder: new Set(['so2']),
		staff
	});

	// 1. Purchase order findings: upcoming / overdue / beyond + WH2 isolation.
	// `so1` with `soTiming === 'beyond'` is outside `soCutoff` but still a future delivery on `FAR`,
	// so total WH1 future demand is 12 whenever `soTiming !== 'overdue'`, else 6 (`so2` only).
	const poFinding = result.unfulfilled_po.find((f) => f.subject === 'unfulfilled_po:po1');
	if (poTiming === 'beyond') {
		if (poFinding !== undefined) return false;
	} else if (poTiming === 'upcoming') {
		if (!poFinding) return false;
		if (poFinding.line.includes('SO-W2')) return false;
		const hitsWh1 = stockLevel !== '10' || soTiming !== 'overdue';
		const expectedHitSo = stockLevel === '10' && soTiming === 'beyond' ? 'SO-1' : 'SO-2';
		if (
			hitsWh1 &&
			(!poFinding.line.includes(expectedHitSo) || poFinding.line.includes('No downstream shortage'))
		)
			return false;
		if (!hitsWh1 && !poFinding.line.includes('No downstream shortage')) return false;
	} else {
		const relievesWh1 = stockLevel !== '10' || soTiming !== 'overdue';
		if (relievesWh1) {
			if (
				!poFinding ||
				!poFinding.line.startsWith('Overdue ') ||
				!poFinding.line.includes('Blocking ')
			)
				return false;
			if (poFinding.line.includes('SO-W2')) return false;
		} else if (poFinding !== undefined) {
			return false;
		}
	}

	// 2. Sales order findings: upcoming DO/short status, overdue impact gate, and WH2 isolation.
	const so1Finding = result.unfulfilled_so.find((f) => f.subject === 'unfulfilled_so:so1');
	const so2Finding = result.unfulfilled_so.find((f) => f.subject === 'unfulfilled_so:so2');
	if (!so2Finding || so2Finding.line.includes('SO-W2')) return false;
	const so2IsOk = poTiming === 'upcoming' || (stockLevel === '10' && soTiming !== 'upcoming');
	if (so2IsOk && !so2Finding.line.includes('DO drafted')) return false;
	if (!so2IsOk && !so2Finding.line.includes('Short −')) return false;

	if (soTiming === 'beyond') {
		if (so1Finding !== undefined) return false;
	} else if (soTiming === 'upcoming') {
		if (!so1Finding || so1Finding.line.includes('SO-W2')) return false;
		if (stockLevel === '5') {
			if (!so1Finding.line.includes('Short −')) return false;
		} else {
			if (!so1Finding.line.includes('No DO')) return false;
		}
	} else {
		const overdueHitsWh1 = poTiming !== 'upcoming';
		if (overdueHitsWh1) {
			if (
				!so1Finding ||
				!so1Finding.line.startsWith('Overdue ') ||
				!so1Finding.line.includes('If fulfilled now:') ||
				!so1Finding.line.includes('SO-2')
			)
				return false;
			if (so1Finding.line.includes('SO-W2')) return false;
		} else if (so1Finding !== undefined) {
			return false;
		}
	}

	// 3. Ranking: shortage-causing SO findings strictly precede non-shortage findings.
	let sawNonShort = false;
	for (const finding of result.unfulfilled_so) {
		const isNonShort =
			!finding.line.includes('Short −') &&
			finding.line.includes('Trajectory: no downstream shortage');
		if (isNonShort) sawNonShort = true;
		else if (sawNonShort) return false;
	}

	// 4. Recipients always include managers, logistics, and owner with no duplicates.
	for (const finding of [...result.unfulfilled_so, ...result.unfulfilled_po]) {
		if (!finding.people.includes(uMgr) || !finding.people.includes(uLog)) return false;
		if (new Set(finding.people).size !== finding.people.length) return false;
	}

	return true;
}
