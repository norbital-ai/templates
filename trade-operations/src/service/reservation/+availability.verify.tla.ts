// Direct-import formal verification of `./+service.ts` reservation preflight, freshness/availability guard, and approval-race guard.
import { Instant, PlainDate, type Id } from '@norbital-ai/fuselage/pure';
import type { InstanceId } from '@norbital-ai/fuselage';
import type { StockAvailabilityAnswer, StoredLine } from '../stock_availability/+service.js';
import {
	evaluateReserveStock,
	evaluateReservedGone,
	validateReservePreflight,
	type Reserving
} from './+service.ts';

type PreflightCase = 'ok' | 'late' | 'no_warehouse' | 'transfer';
type StockCase = 'ok' | 'stale' | 'unavailable';

const TODAY = PlainDate.make('2026-06-15');
const PAST = PlainDate.make('2026-06-10');
const DUE = PlainDate.make('2026-06-18');
const NOW_MS = Date.parse('2026-06-15T10:00:00.000Z');

let preflightCase: PreflightCase = 'ok';
let stockCase: StockCase = 'ok';

export function setAvailabilityCase(p: PreflightCase, s: StockCase) {
	preflightCase = p;
	stockCase = s;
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

/** Reservation preflight rejects late/unplaced raises, stock check rejects stale or insufficient stock, and approval-commit rejects vanished stock. */
export function reservationPreflightStockAndGoneGuardsSound() {
	const s1 = testInstanceId<'kingdee'>('s1');
	const p1 = testId<'products'>('p1');
	const w1 = testId<'warehouses'>('w1');
	const o1 = testId<'orders'>('o1');
	const l1 = testId<'order_lines'>('l1');
	const l2 = testId<'order_lines'>('l2');
	const u1 = testId<'sys_user'>('u1');

	const baseRow: Reserving = {
		row: 0,
		line: l1,
		product: p1,
		order: o1,
		warehouse: preflightCase === 'no_warehouse' ? null : w1,
		date: preflightCase === 'late' ? PAST : DUE,
		beforeDate: DUE,
		unit: 't',
		open: '6',
		reserved: '5',
		beforeReserved: '0',
		raised: true
	};
	const preRows: readonly Reserving[] =
		preflightCase === 'transfer'
			? [
					baseRow,
					{
						...baseRow,
						row: 1,
						line: l2,
						reserved: '0',
						beforeReserved: '5',
						raised: false
					}
				]
			: [baseRow];

	const pre = validateReservePreflight(preRows, TODAY);
	if (preflightCase === 'late' && (pre.kind !== 'refuse' || pre.key !== 'errors.reserve_late'))
		return false;
	if (
		preflightCase === 'no_warehouse' &&
		(pre.kind !== 'refuse' || pre.key !== 'errors.reserve_no_warehouse')
	)
		return false;
	if (preflightCase === 'transfer' && pre.kind !== 'check_transfer') return false;
	if (preflightCase === 'ok' && pre.kind !== 'proceed') return false;

	const observed =
		stockCase === 'stale'
			? Instant.make('2026-06-15T08:00:00.000Z')
			: Instant.make('2026-06-15T09:50:00.000Z');
	const onHand = stockCase === 'unavailable' ? '3' : '10';
	const answer: StockAvailabilityAnswer = {
		sys_integration: {
			rows: [
				{
					id: s1,
					state: 'connected',
					status: {
						observed: {
							'stock_snapshots.sync.kingdee': observed,
							'source_stock_commitments.sync.kingdee': observed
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
					source_updated_at: observed,
					created_at: observed,
					created_by: null,
					updated_at: observed,
					updated_by: null
				}
			]
		},
		stock_snapshots: {
			rows: [
				{
					key: { source: s1, product: p1, warehouse: w1, unit: 't' },
					sum: { on_hand: onHand }
				}
			]
		},
		order_lines: { rows: [] },
		source_stock_commitments: { rows: [] }
	};

	const claimRow: Reserving = { ...baseRow, warehouse: w1, date: DUE };
	const stockRefusal = evaluateReserveStock({
		rows: [claimRow],
		holding: [claimRow],
		answer,
		today: TODAY,
		nowMs: NOW_MS
	});
	if (stockCase === 'ok' && stockRefusal !== null) return false;
	if (stockCase === 'stale' && stockRefusal?.key !== 'errors.reserve_stale') return false;
	if (stockCase === 'unavailable' && stockRefusal?.key !== 'errors.reserve_unavailable')
		return false;

	const storedLine: StoredLine = {
		id: l1,
		revision: 1,
		product: p1,
		unit: 't',
		open_qty: '6',
		reserved: '5',
		created_at: Instant.make('2026-06-15T00:00:00.000Z'),
		group: null,
		order: {
			id: o1,
			revision: 1,
			active: true,
			ledger: s1,
			number: 'SO-1',
			direction: 'sales',
			linked: true,
			owner: u1,
			owner_name: 'Alice',
			warehouse: w1,
			ordered_on: TODAY,
			estimated_delivery_date: DUE,
			unaudited: false
		}
	};
	const goneRefusal = evaluateReservedGone({
		holding: [storedLine],
		leaves: [storedLine],
		answer,
		held: { orders: [o1] },
		today: TODAY
	});
	return stockCase === 'unavailable'
		? goneRefusal?.key === 'errors.reserve_stock_gone'
		: goneRefusal === null;
}
