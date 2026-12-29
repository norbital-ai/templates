// Direct-import formal verification of `./+service.ts` (`overLimitKernel`, `overLimit`, `tonnesOf`, `soldOrders`)
// under 2-salesperson concurrent CAS over a shared daily team selling limit (`2` tonnes).
import {
	PlainDate,
	atomicUpdate,
	formatDecimalPlain,
	getRow,
	type Id,
	type TableRow
} from '@norbital-ai/fuselage/pure';
import {
	evaluateSellingLimits,
	overLimit,
	overLimitKernel,
	soldOrders,
	tonnesOf
} from './+service.ts';

type Seller = 's1' | 's2';
type QuotaRow = { readonly sold: number };

const DAY = PlainDate.make('2026-06-15');

let quotaTable: Record<string, TableRow<QuotaRow>> = {
	team_a: { revision: 1, data: { sold: 0 } }
};
let s1SnapshotRev = 0;
let s1SnapshotSold = 0;
let s2SnapshotRev = 0;
let s2SnapshotSold = 0;
let committedSalesTotal = 0;

export function sellerReadQuota(seller: Seller) {
	const row = getRow(quotaTable, 'team_a');
	if (row === undefined || row.revision >= 4) return;
	if (seller === 's1' && s1SnapshotRev === 0) {
		s1SnapshotRev = row.revision;
		s1SnapshotSold = row.data.sold;
	} else if (seller === 's2' && s2SnapshotRev === 0) {
		s2SnapshotRev = row.revision;
		s2SnapshotSold = row.data.sold;
	}
}

export function sellerCommitSale(seller: Seller, asked: 1 | 2) {
	const snapRev = seller === 's1' ? s1SnapshotRev : s2SnapshotRev;
	const snapSold = seller === 's1' ? s1SnapshotSold : s2SnapshotSold;
	if (snapRev === 0) return;
	const askedTonnes = tonnesOf([{ quantity: String(asked * 1000), unit: 'kg' }]);
	const refused = overLimitKernel(
		'Sales A',
		'2',
		DAY,
		String(snapSold),
		formatDecimalPlain(askedTonnes)
	);
	if (refused === null) {
		const nextTable = { ...quotaTable };
		const res = atomicUpdate(nextTable, 'team_a', snapRev, (cur): QuotaRow => ({
			sold: cur.sold + asked
		}));
		if (res.kind === 'committed') {
			quotaTable = nextTable;
			committedSalesTotal += asked;
		}
	}
	if (seller === 's1') s1SnapshotRev = 0;
	else s2SnapshotRev = 0;
}

const isTestId = <T extends string>(raw: string): raw is Id<T> => raw.length > 0;
const testId = <T extends string>(raw: string): Id<T> => {
	if (!isTestId<T>(raw)) throw new RangeError('Empty test id');
	return raw;
};

/** Two salespeople racing with read -> CAS commit never exceed the team's daily limit of 2 tonnes. */
export function concurrentSellingLimitConserved() {
	const row = getRow(quotaTable, 'team_a');
	if (row === undefined) return false;
	if (row.data.sold !== committedSalesTotal) return false;
	if (row.data.sold > 2) return false;
	const u1 = testId<'sys_user'>('s1');
	const t1 = testId<'sys_team'>('team_a');
	const query = soldOrders([u1], [DAY]);
	if (query.direction.eq !== 'sales' || query.archived.eq !== false) return false;
	const oneMore = overLimit(
		{ team: { id: t1, name: 'Sales A' }, daily_quantity: '2' },
		DAY,
		String(row.data.sold),
		tonnesOf([
			{ quantity: '1000', unit: 'kg' },
			{ quantity: '5', unit: 'pcs' }
		])
	);
	const o1 = testId<'orders'>('o1');
	const l1 = testId<'order_lines'>('l1');
	const l2 = testId<'order_lines'>('l2');
	const batchEval = evaluateSellingLimits({
		limits: [{ team: { id: t1, name: 'Sales A' }, daily_quantity: '2' }],
		written: [{ row: 0, line: l1, owner: u1, on: DAY, quantity: '1000', unit: 'kg', was: null }],
		teamOf: new Map([[u1, t1]]),
		soldOrders: [{ id: o1, ordered_on: DAY, owner: u1 }],
		otherLines:
			row.data.sold > 0 ? [{ id: l2, order: o1, quantity: String(row.data.sold), unit: 't' }] : []
	});
	if ((batchEval !== null) !== row.data.sold >= 2) return false;
	return oneMore === null ? row.data.sold <= 1 : row.data.sold >= 2;
}
