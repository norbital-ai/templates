// Direct-import formal verification of `./+service.ts` (draft sales shortage impact, purchase cover relief, openOf clamping).
import { Instant, PlainDate, type Id } from '@norbital-ai/fuselage/pure';
import type { InstanceId } from '@norbital-ai/fuselage';
import type { StockAvailabilityAnswer } from '../stock_availability/+service.js';
import { openOf, orderImpactOf, summarizeOrderImpact } from './+service.ts';

type DraftMode = 'sales_short' | 'sales_less' | 'sales_undated' | 'purchase_covers';
type ShippedCase = '0' | '4' | '10';

const TODAY = PlainDate.make('2026-06-15');
const DUE_1 = PlainDate.make('2026-06-16');
const DUE_2 = PlainDate.make('2026-06-18');
const NOW_MS = Date.parse('2026-06-15T10:00:00.000Z');

let draftMode: DraftMode = 'sales_short';
let shipped: ShippedCase = '0';
let closed = false;

export function setDraftMode(mode: DraftMode) {
	draftMode = mode;
	shipped = '0';
	closed = false;
}

export function setOpenCase(s: ShippedCase, isClosed: boolean) {
	draftMode = 'sales_short';
	shipped = s;
	closed = isClosed;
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

/** Draft sales orders report induced downstream shortages, draft purchases report covered shortages, and `openOf` clamps to non-negative open qty. */
export function orderImpactAndOpenQtySound() {
	const oOpen = openOf({ quantity: '10', shipped, closed });
	const expectedOpen = closed || shipped === '10' ? '0' : shipped === '4' ? '6' : '10';
	if (oOpen !== expectedOpen) return false;
	if (openOf({ quantity: 'not-a-number' }) !== null) return false;

	const s1 = testInstanceId<'kingdee'>('s1');
	const p1 = testId<'products'>('p1');
	const w1 = testId<'warehouses'>('w1');
	const o1 = testId<'orders'>('o1');
	const l1 = testId<'order_lines'>('l1');
	const u1 = testId<'sys_user'>('u1');
	const obs = Instant.make('2026-06-15T09:55:00.000Z');
	const createdAt = Instant.make('2026-06-14T00:00:00.000Z');

	// Warehouse has 10t stock; existing SO on DUE_2 wants 8t (short when draft takes 5t), 4t (less cushion when draft takes 5t), or 12t (covered by 5t PO).
	const existingWanted =
		draftMode === 'purchase_covers' ? '12' : draftMode === 'sales_less' ? '4' : '8';
	const committed: StockAvailabilityAnswer = {
		sys_integration: {
			rows: [
				{
					id: s1,
					state: 'connected',
					status: {
						observed: {
							'stock_snapshots.sync.kingdee': obs,
							'source_stock_commitments.sync.kingdee': obs
						}
					}
				}
			]
		},
		products: {
			rows: [
				{
					id: p1,
					revision: 1,
					name: 'Resin A',
					source: s1,
					external_code: 'P1',
					source_number: 'P1',
					unit: 't'
				}
			]
		},
		commercial_settings: {
			rows: [{ stock_fresh_minutes: 30 }]
		},
		warehouses: {
			rows: [
				{
					id: w1,
					revision: 1,
					name: 'WH-1',
					source: s1,
					external_code: 'W1',
					source_number: 'W1',
					address: null,
					address_override: null,
					group_code: 'EAST',
					group_name: 'East',
					active: true,
					source_updated_at: obs,
					created_at: obs,
					created_by: null,
					updated_at: obs,
					updated_by: null
				}
			]
		},
		stock_snapshots: {
			rows: [
				{
					key: { source: s1, product: p1, warehouse: w1, unit: 't' },
					sum: { on_hand: '10' }
				}
			]
		},
		order_lines: {
			rows: [
				{
					id: l1,
					revision: 1,
					product: p1,
					unit: 't',
					open_qty: existingWanted,
					reserved: '0',
					created_at: createdAt,
					group: null,
					order: {
						id: o1,
						revision: 1,
						active: true,
						ledger: s1,
						number: 'SO-EXISTING',
						direction: 'sales',
						linked: true,
						owner: u1,
						owner_name: 'Alice',
						warehouse: w1,
						ordered_on: PlainDate.make('2026-06-14'),
						estimated_delivery_date: DUE_2,
						unaudited: false
					}
				}
			]
		},
		source_stock_commitments: { rows: [] }
	};

	const result = orderImpactOf(
		committed,
		{
			order: null,
			direction: draftMode === 'purchase_covers' ? 'purchasing' : 'sales',
			written: {
				warehouse: w1,
				ordered_on: TODAY,
				lines: [
					{
						id: null,
						product: p1,
						open: '5',
						date: draftMode === 'sales_undated' ? null : DUE_1
					}
				]
			}
		},
		{ today: TODAY, now: NOW_MS }
	);

	const summary = summarizeOrderImpact(result.affected, result.uncounted);
	const managerSummary = summarizeOrderImpact(result.affected, result.uncounted, {
		includeLess: true
	});
	if (summary.actionable.some((a) => a.part === 'less')) return false;
	if (summary.ownShort + summary.ownCovered !== summary.ownTotal) return false;
	if (managerSummary.downstreamLessCount !== summary.downstreamLessCount) return false;

	if (draftMode === 'sales_undated') {
		return (
			result.uncounted.has('no_date') &&
			result.affected.length === 0 &&
			summary.hasUncounted &&
			managerSummary.actionable.length === 0
		);
	}
	if (draftMode === 'sales_less') {
		// Own line takes 5t on DUE_1 -> existing 4t on DUE_2 stays covered (10 - 5 - 4 = 1t left, was 6t left):
		// hidden from regular users (`summary`), visible in full detail to approving managers (`managerSummary`).
		const hasLess = result.affected.some((a) => a.part === 'less' && a.delivery.line.lineId === l1);
		return (
			hasLess &&
			summary.downstreamShortCount === 0 &&
			summary.downstreamLessCount === 1 &&
			!summary.hasDownstreamEffect &&
			managerSummary.actionable.some((a) => a.part === 'less' && a.delivery.line.lineId === l1)
		);
	}
	if (draftMode === 'sales_short') {
		// Own line takes 5t on DUE_1 -> existing 8t on DUE_2 goes short by 3t.
		const hasOwn = result.affected.some((a) => a.part === 'own');
		const makesShort = result.affected.some(
			(a) => a.part === 'short' && a.delivery.line.lineId === l1
		);
		return (
			hasOwn &&
			makesShort &&
			summary.downstreamShortCount === 1 &&
			summary.hasDownstreamEffect &&
			managerSummary.actionable.some((a) => a.part === 'short' && a.delivery.line.lineId === l1)
		);
	}
	// Purchase of 5t on DUE_1 covers existing 12t on DUE_2 (10 + 5 = 15 >= 12).
	return (
		result.affected.some((a) => a.part === 'covered' && a.delivery.line.lineId === l1) &&
		summary.downstreamCoveredCount === 1 &&
		summary.hasDownstreamEffect
	);
}
