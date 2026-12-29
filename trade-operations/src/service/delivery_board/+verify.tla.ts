// Direct-import formal verification of `./+service.ts` (rowDays === balanceOn/changeOn equivalence, per-warehouse scoping + 0 fallback, dayFigures conservation, boardDays & sumDay).
import {
	DECIMAL_ZERO,
	PlainDate,
	addDecimal,
	cmpDecimal,
	parseDecimalUnsafe,
	subDecimal,
	type Id,
	type ScaledDecimal
} from '@norbital-ai/fuselage/pure';
import { project } from '../projection/+service.js';
import {
	balanceOn,
	boardDays,
	changeOn,
	dayFigures,
	rowDays,
	sumDay,
	type Books
} from './+service.ts';

type ScopeMode = 'all' | 'w1' | 'w2_empty';
type DayPick = 'past' | 'today' | 'ahead';

const YESTERDAY = PlainDate.unsafe('2026-06-14');
const TODAY = PlainDate.unsafe('2026-06-15');
const TOMORROW = PlainDate.unsafe('2026-06-16');

let scopeMode: ScopeMode = 'all';
let dayPick: DayPick = 'today';

export function setBoardCase(s: ScopeMode, d: DayPick) {
	scopeMode = s;
	dayPick = d;
}

const isTestId = <T extends string>(raw: string): raw is Id<T> => raw.length > 0;
const testId = <T extends string>(raw: string): Id<T> => {
	if (!isTestId<T>(raw)) throw new RangeError('Empty test id');
	return raw;
};

const sameOpt = (a: ScaledDecimal | null, b: ScaledDecimal | null): boolean =>
	a === null && b === null ? true : a !== null && b !== null && cmpDecimal(a, b) === 0;

/** `rowDays` matches `balanceOn`/`changeOn` identically across all/warehouse/empty-warehouse scopes, `dayFigures` conserves balances, and `boardDays` filters strictly by warehouse. */
export function boardSweepConservationAndWarehouseScopingSound() {
	const w1 = testId<'warehouses'>('w1');
	const w2 = testId<'warehouses'>('w2');
	const o1 = testId<'orders'>('o1');
	const o2 = testId<'orders'>('o2');
	const l1 = testId<'order_lines'>('l1');
	const l2 = testId<'order_lines'>('l2');
	const p1 = testId<'products'>('p1');

	const regionKey =
		scopeMode === 'all' ? undefined : scopeMode === 'w1' ? `warehouse:${w1}` : `warehouse:${w2}`;

	const projection = project({
		today: TODAY,
		unit: 't',
		stock: new Map([[`warehouse:${w1}`, parseDecimalUnsafe('10')]]),
		lines: [
			{
				kind: 'order',
				lineId: l1,
				line: l1,
				orderId: o1,
				orderNumber: 'SO-1',
				direction: 'sales',
				linked: true,
				ownerId: null,
				ownerName: null,
				batchLabel: '',
				date: TOMORROW,
				openQty: '4',
				reserved: '1',
				unit: 't',
				orderedOn: YESTERDAY,
				createdAt: '2026-06-14T00:00:00.000Z',
				regionKey: `warehouse:${w1}`,
				unaudited: false,
				held: false
			},
			{
				kind: 'order',
				lineId: l2,
				line: l2,
				orderId: o2,
				orderNumber: 'SO-UNDATED',
				direction: 'sales',
				linked: true,
				ownerId: null,
				ownerName: null,
				batchLabel: '',
				date: null,
				openQty: '2',
				reserved: '0',
				unit: 't',
				orderedOn: YESTERDAY,
				createdAt: '2026-06-14T00:00:00.000Z',
				regionKey: `warehouse:${w1}`,
				unaudited: false,
				held: false
			}
		]
	});

	const books: Books = {
		projection,
		history: [
			{
				region_key: `warehouse:${w1}`,
				on_date: YESTERDAY,
				closing_on_hand: '10',
				unit: 't'
			}
		],
		unit: 't',
		knownThrough: YESTERDAY,
		...(regionKey !== undefined ? { regionKey } : {})
	};

	const dates = [YESTERDAY, TODAY, TOMORROW] as const;
	const sweep = rowDays(books, TODAY, dates);
	for (let i = 0; i < dates.length; i++) {
		const day = dates[i];
		const cell = sweep[i];
		if (!day || !cell) return false;
		if (!sameOpt(cell.balance, balanceOn(books, TODAY, day))) return false;
		if (!sameOpt(cell.change, changeOn(books, TODAY, day))) return false;
	}

	// Empty warehouse `w2` falls back cleanly to 0 balance (not null) when projection is known.
	if (scopeMode === 'w2_empty') {
		const todayBal = balanceOn(books, TODAY, TODAY);
		if (todayBal === null || cmpDecimal(todayBal, DECIMAL_ZERO) !== 0) return false;
	}

	const pickedDay = dayPick === 'past' ? YESTERDAY : dayPick === 'today' ? TODAY : TOMORROW;
	const figs = dayFigures(books, TODAY, pickedDay);
	if (figs.kind === 'today') {
		const expectedAfter = addDecimal(
			subDecimal(subDecimal(figs.before, figs.reserved), figs.out),
			figs.in
		);
		if (figs.after === null || cmpDecimal(expectedAfter, figs.after) !== 0) return false;
	} else if (figs.kind === 'ahead' && figs.before !== null && figs.after !== null) {
		const expectedAfter = addDecimal(subDecimal(figs.before, figs.out), figs.in);
		if (cmpDecimal(expectedAfter, figs.after) !== 0) return false;
	}

	const board = boardDays(
		projection,
		{
			lines: [
				{
					id: testId<'order_lines'>('lp1'),
					product: p1,
					unit: 't',
					quantity: '3',
					shipped_quantity: '3',
					line_closed: false,
					order: {
						id: o1,
						number: 'SO-PAST',
						direction: 'sales',
						warehouse: w1,
						estimated_delivery_date: YESTERDAY,
						active: true
					},
					group: null
				}
			],
			others: [],
			from: YESTERDAY
		},
		new Map(),
		't',
		TODAY,
		regionKey
	);
	const tomorrowSum = sumDay(board.days.get(TOMORROW));
	if (scopeMode === 'w2_empty') {
		return tomorrowSum === null && board.undated.length === 0;
	}
	return tomorrowSum?.orders === 1 && tomorrowSum.state === 'planned' && board.undated.length === 1;
}
