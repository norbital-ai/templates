// Direct-import formal verification of `src/service/reserved_goods/+service.ts`.
// Proves:
// 1. Warehouse scope filtering (`all`, `none`, specific warehouse) is exact.
// 2. Conservation per unit: visibleReserved + othersReserved === totalReserved, all non-negative.
// 3. Zero leak: anonymous `others` reservations never appear as named order rows.
import {
	DECIMAL_ZERO,
	PlainDate,
	addDecimal,
	cmpDecimal,
	Instant,
	type Id
} from '@norbital-ai/fuselage/pure';
import type { InstanceId } from '@norbital-ai/fuselage';
import { project } from '../projection/+service.js';
import type { ProjectedStock, StockScope } from '../stock_availability/+service.js';
import { buildReservedGoodsView, matchesReservedScope } from './+service.ts';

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

type ScopeMode = 'all' | 'w1' | 'none';

let scopeMode: ScopeMode = 'all';
let includeOthers = true;

export function setReservedCase(nextScope: ScopeMode, withOthers: boolean) {
	scopeMode = nextScope;
	includeOthers = withOthers;
}

/** Reserved goods view conserves totals across visible + others and never leaks others' orders into rows. */
export function reservedGoodsConservationAndIsolation() {
	const scope: StockScope =
		scopeMode === 'all' ? 'all' : scopeMode === 'none' ? 'none' : 'warehouse:w1';
	if (matchesReservedScope('warehouse:w1', 'all') !== true) return false;
	if (matchesReservedScope('warehouse:w1', 'none') !== false) return false;
	if (matchesReservedScope(null, 'none') !== true) return false;

	const src = testInstanceId<'kingdee'>('k1');
	const prodId = testId<'products'>('p1');
	const orderId = testId<'orders'>('o1');
	const lineId = testId<'order_lines'>('l1');
	const userId = testId<'sys_user'>('u1');
	const today = PlainDate.make('2026-06-10');
	const due = PlainDate.make('2026-06-15');
	const created = Instant.make('2026-06-09T00:00:00.000Z');

	const lines = [
		{
			kind: 'order' as const,
			lineId: lineId,
			line: lineId,
			orderId,
			orderNumber: 'TR-2026-0001',
			direction: 'sales' as const,
			linked: true,
			ownerId: userId,
			ownerName: 'Alice',
			batchLabel: 'B1',
			date: due,
			openQty: '5',
			reserved: '3',
			unit: 't',
			orderedOn: today,
			createdAt: created,
			regionKey: 'warehouse:w1',
			unaudited: false,
			held: false
		},
		...(includeOthers
			? [
					{
						kind: 'others' as const,
						lineId: 'others:1',
						lines: 2,
						direction: 'sales' as const,
						linked: true,
						date: due,
						openQty: '4',
						reserved: '2',
						unit: 't',
						orderedOn: today,
						createdAt: created,
						regionKey: 'warehouse:w1',
						unaudited: false,
						held: false
					}
				]
			: [])
	];

	const stock = new Map<string | null, { readonly value: bigint; readonly scale: number }>([
		['warehouse:w1', { value: 10n, scale: 0 }]
	]);
	const projection = project({ today, stock, unit: 't', lines });
	const projected: ProjectedStock = {
		$id: prodId,
		source_id: src,
		product: 'Resin A',
		code: 'RA-1',
		unit: 't',
		stock: '10',
		reserved: includeOthers ? '5' : '3',
		due: '0',
		available: includeOthers ? '5' : '7',
		stock_as_of: created,
		short_from: null,
		planned: true,
		regions: [
			{
				region_key: 'warehouse:w1',
				region: 'East Hub',
				stock: '10',
				reserved: includeOthers ? '5' : '3',
				due: '0',
				available: includeOthers ? '5' : '7'
			}
		],
		parts: {
			product: {
				id: prodId,
				revision: 1,
				source: src,
				external_code: 'RA',
				source_number: 'RA-1',
				name: 'Resin A',
				unit: 't'
			},
			unit: 't',
			stock,
			lines,
			dated_ahead: [],
			stock_as_of: created,
			days_read_at: null
		},
		projection
	};

	const view = buildReservedGoodsView([projected], scope);
	if (scopeMode === 'none') {
		return view.rows.length === 0 && view.totalsByUnit.length === 0;
	}
	if (view.rows.length !== 1) return false;
	if (view.rows.some((r) => r.orderId === null)) return false;
	const totals = view.totalsByUnit[0];
	if (!totals) return false;
	if (
		cmpDecimal(addDecimal(totals.visibleReserved, totals.othersReserved), totals.totalReserved) !==
		0
	) {
		return false;
	}
	if (cmpDecimal(totals.visibleReserved, DECIMAL_ZERO) <= 0) return false;
	if (
		includeOthers &&
		(totals.othersLines !== 2 || cmpDecimal(totals.othersReserved, DECIMAL_ZERO) <= 0)
	) {
		return false;
	}
	if (
		!includeOthers &&
		(totals.othersLines !== 0 || cmpDecimal(totals.othersReserved, DECIMAL_ZERO) !== 0)
	) {
		return false;
	}
	return true;
}
