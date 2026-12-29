// Direct-import formal verification of production Treasury `src/service/calculations/+service.ts` (`headroomKernel`, `openAt`)
// under 2-operator concurrent CAS facility drawdown activation and settlement.
import { atomicUpdate, getRow, type TableRow } from '@norbital-ai/fuselage/pure';
import { headroomKernel, openAt, type DrawdownStatus } from './+service.ts';

type Prod = 'lc' | 'fx' | 'cash';
type Operator = 'op1' | 'op2';
type FacilityBook = {
	readonly d1Status: DrawdownStatus;
	readonly d1Prod: Prod;
	readonly d2Status: DrawdownStatus;
};

let bookTable: Record<string, TableRow<FacilityBook>> = {
	f1: { revision: 1, data: { d1Status: 'earmarked', d1Prod: 'lc', d2Status: 'earmarked' } }
};
let op1Rev = 0;
let op1Avail = 0;
let op2Rev = 0;
let op2Avail = 0;

const linesOf = (b: FacilityBook) => [
	{
		id: 'd1',
		status: b.d1Status,
		product: b.d1Prod,
		amount_usd: '600.00',
		start_date: '2026-06-01',
		due_date: '2026-06-30',
		application_date: '2026-06-01',
		settlement_date: null,
		facility: 'f1'
	},
	{
		id: 'd2',
		status: b.d2Status,
		product: 'if' as const,
		amount_usd: '600.00',
		start_date: '2026-06-01',
		due_date: '2026-06-30',
		application_date: '2026-06-01',
		settlement_date: '2026-06-15',
		facility: 'f1'
	}
];

const currentHeadroom = (b: FacilityBook) =>
	headroomKernel(
		[{ id: 'f1', name: 'Main', status: 'active', limit: '1000.00', bank: { code: 'DBS' } }],
		linesOf(b)
	)[0];

export function operatorReadHeadroom(op: Operator) {
	const row = getRow(bookTable, 'f1');
	if (row === undefined || row.revision >= 4) return;
	const hr = currentHeadroom(row.data);
	const free = hr ? Number(hr.limit) - Number(hr.used) : 0;
	if (op === 'op1' && op1Rev === 0) {
		op1Rev = row.revision;
		op1Avail = free;
	} else if (op === 'op2' && op2Rev === 0) {
		op2Rev = row.revision;
		op2Avail = free;
	}
}

export function operatorActivateDrawdown(op: Operator, prod: Prod) {
	const rev = op === 'op1' ? op1Rev : op2Rev;
	const avail = op === 'op1' ? op1Avail : op2Avail;
	if (rev === 0) return;
	const row = getRow(bookTable, 'f1');
	if (row === undefined) return;
	const currentStatus = op === 'op1' ? row.data.d1Status : row.data.d2Status;
	if (currentStatus !== 'earmarked') return;
	const consumesLimit = op === 'op2' || (prod !== 'fx' && prod !== 'cash');
	if (consumesLimit && avail < 600) return;
	const nextTable = { ...bookTable };
	const res = atomicUpdate(nextTable, 'f1', rev, (cur): FacilityBook =>
		op === 'op1' ? { ...cur, d1Status: 'active', d1Prod: prod } : { ...cur, d2Status: 'active' }
	);
	if (res.kind === 'committed') bookTable = nextTable;
	if (op === 'op1') op1Rev = 0;
	else op2Rev = 0;
}

export function settleOrCancelDrawdown(slot: 1 | 2, next: 'settled' | 'cancelled') {
	const row = getRow(bookTable, 'f1');
	if (row === undefined || row.revision >= 4) return;
	const curStatus = slot === 1 ? row.data.d1Status : row.data.d2Status;
	if (curStatus === 'settled' || curStatus === 'cancelled') return;
	const nextTable = { ...bookTable };
	const res = atomicUpdate(nextTable, 'f1', row.revision, (cur): FacilityBook =>
		slot === 1 ? { ...cur, d1Status: next } : { ...cur, d2Status: next }
	);
	if (res.kind === 'committed') bookTable = nextTable;
}

/** CAS drawdown activation never overdraws active limit (`used <= 1000`), and `used + earmarked + available === limit`. */
export function facilityHeadroomExactConservation() {
	const row = getRow(bookTable, 'f1');
	if (row === undefined) return false;
	const b = row.data;
	const hr = currentHeadroom(b);
	if (!hr) return false;
	const used = Number(hr.used);
	const earmarked = Number(hr.earmarked);
	const available = Number(hr.available);
	if (used > 1000) return false;
	if (Math.abs(used + earmarked + available - 1000) > 1e-6) return false;
	const l1Uses =
		(b.d1Status === 'applied' || b.d1Status === 'active') &&
		b.d1Prod !== 'fx' &&
		b.d1Prod !== 'cash';
	const l2Uses = b.d2Status === 'applied' || b.d2Status === 'active';
	if (Math.abs(used - ((l1Uses ? 600 : 0) + (l2Uses ? 600 : 0))) > 1e-6) return false;
	const line1 = linesOf(b)[0];
	if (!line1) return false;
	if ((b.d1Status === 'cancelled' || b.d1Status === 'earmarked') && openAt(line1, '2026-06-15')) {
		return false;
	}
	return true;
}
