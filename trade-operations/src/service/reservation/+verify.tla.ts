// Direct-import formal verification of `./+service.ts` zero-sum transfer balance (`evaluateTransferBalance`).
// Proves strict zero-sum conservation across kg/t units and individual warehouses (never leaking across warehouses or
// drawing extra stock from Available). Concurrent 2-salesperson daily limit CAS lives in `+selling_limit.verify.tla.ts`.
import { evaluateTransferBalance } from './+service.ts';

type WarehousePool = 'warehouse:w1' | 'warehouse:w2' | 'none';
type Unit = 't' | 'kg' | 'pcs';
type Qty = 0 | 1 | 2;

let srcRegion: WarehousePool = 'warehouse:w1';
let dstRegion: WarehousePool = 'warehouse:w1';
let dstUnit: Unit = 't';
let dropTonnes: Qty = 1;
let raiseUnits: Qty = 1;

export function setRegionsAndUnit(sr: WarehousePool, dr: WarehousePool, du: Unit) {
	srcRegion = sr;
	dstRegion = dr;
	dstUnit = du;
}

export function setAmounts(drop: Qty, raise: Qty) {
	dropTonnes = drop;
	raiseUnits = raise;
}

/** Mixed drop+raise batches only balance when placed, unit-compatible, same-warehouse, and exact zero-sum. */
export function transferBalanceStrictZeroSum() {
	const raiseText = dstUnit === 'kg' ? String(raiseUnits * 1000) : String(raiseUnits);
	const result = evaluateTransferBalance([
		{
			row: 0,
			product: 'p1',
			regionKey: srcRegion === 'none' ? null : srcRegion,
			unit: 't',
			before: '2',
			after: String(2 - dropTonnes)
		},
		{
			row: 1,
			product: 'p1',
			regionKey: dstRegion === 'none' ? null : dstRegion,
			unit: dstUnit,
			before: '0',
			after: raiseText
		}
	]);
	if (dropTonnes === 0 || raiseUnits === 0) return result.kind === 'none';
	if (srcRegion === 'none' || dstRegion === 'none') {
		return result.kind === 'invalid' && result.key === 'errors.reserve_no_warehouse';
	}
	if (dstUnit === 'pcs') {
		return result.kind === 'invalid' && result.key === 'errors.unit_mismatch';
	}
	if (srcRegion !== dstRegion) {
		return result.kind === 'invalid' && result.key === 'errors.give_region_mismatch';
	}
	if (dropTonnes !== raiseUnits) {
		return result.kind === 'invalid' && result.key === 'errors.give_unbalanced';
	}
	return result.kind === 'balanced';
}
