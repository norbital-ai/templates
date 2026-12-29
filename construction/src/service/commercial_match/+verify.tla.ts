// Direct-import formal verification of 3-way commercial matching with 2-clerk concurrent CAS invoice approval
// over a shared purchase order (`limit = 100.00`).
import { atomicUpdate, getRow, type TableRow } from '@norbital-ai/fuselage/pure';
import {
	evaluateThreeWayMatch,
	reconcileThreeWayMatchGroup,
	reconcileThreeWayMatchGroups
} from './+service.ts';

type ParentState = 'missing' | 'cancelled' | 'approved';
type ChildStatus = 'absent' | 'draft' | 'approved' | 'cancelled';
type Amt = 40 | 60;
type Clerk = 'k1' | 'k2';

type PoGroup = {
	readonly parentState: ParentState;
	readonly inv1Status: ChildStatus;
	readonly inv1Amt: Amt;
	readonly inv2Status: ChildStatus;
	readonly inv2Amt: Amt;
};

let poTable: Record<string, TableRow<PoGroup>> = {
	po1: {
		revision: 1,
		data: {
			parentState: 'approved',
			inv1Status: 'absent',
			inv1Amt: 60,
			inv2Status: 'absent',
			inv2Amt: 60
		}
	}
};
let k1Rev = 0;
let k1Snap: PoGroup | null = null;
let k2Rev = 0;
let k2Snap: PoGroup | null = null;

const evaluateGroup = (g: PoGroup) => {
	const parents = new Map<
		string,
		{ readonly id: string; readonly status: string; readonly total_amount: string }
	>();
	if (g.parentState !== 'missing') {
		parents.set('po1', { id: 'po1', status: g.parentState, total_amount: '100.00' });
	}
	const children = [
		...(g.inv1Status === 'absent'
			? []
			: [
					{
						id: 'inv1',
						doc_type: 'invoice',
						status: g.inv1Status,
						total_amount: `${g.inv1Amt}.00`,
						parent_document_id: 'po1'
					}
				]),
		...(g.inv2Status === 'absent'
			? []
			: [
					{
						id: 'inv2',
						doc_type: 'invoice',
						status: g.inv2Status,
						total_amount: `${g.inv2Amt}.00`,
						parent_document_id: 'po1'
					}
				])
	];
	return reconcileThreeWayMatchGroups({ parentsById: parents, children });
};

export function clerkReadPo(clerk: Clerk) {
	const row = getRow(poTable, 'po1');
	if (row === undefined || row.revision >= 3) return;
	if (clerk === 'k1' && k1Rev === 0) {
		k1Rev = row.revision;
		k1Snap = row.data;
	} else if (clerk === 'k2' && k2Rev === 0) {
		k2Rev = row.revision;
		k2Snap = row.data;
	}
}

export function clerkApproveInvoice(clerk: Clerk, amt: Amt) {
	const rev = clerk === 'k1' ? k1Rev : k2Rev;
	const snap = clerk === 'k1' ? k1Snap : k2Snap;
	if (rev === 0 || snap === null) return;
	const candidate: PoGroup =
		clerk === 'k1'
			? { ...snap, inv1Status: 'approved', inv1Amt: amt }
			: { ...snap, inv2Status: 'approved', inv2Amt: amt };
	const verdicts = evaluateGroup(candidate);
	const myVerdict = verdicts.get(clerk === 'k1' ? 'inv1' : 'inv2');
	if (myVerdict !== undefined && myVerdict.match_status !== 'variance') {
		const nextTable = { ...poTable };
		const res = atomicUpdate(nextTable, 'po1', rev, (): PoGroup => candidate);
		if (res.kind === 'committed') poTable = nextTable;
	}
	if (clerk === 'k1') {
		k1Rev = 0;
		k1Snap = null;
	} else {
		k2Rev = 0;
		k2Snap = null;
	}
}

export function submitDraftOrCancel(
	op: 'draft_inv2_60' | 'cancel_po' | 'missing_po' | 'cancel_inv1'
) {
	const row = getRow(poTable, 'po1');
	if (row === undefined || row.revision >= 3) return;
	const cur = row.data;
	let nextData: PoGroup | null = null;
	if (op === 'draft_inv2_60' && cur.inv2Status === 'absent') {
		nextData = { ...cur, inv2Status: 'draft', inv2Amt: 60 };
	} else if (op === 'cancel_po' && cur.parentState === 'approved') {
		nextData = { ...cur, parentState: 'cancelled' };
	} else if (op === 'missing_po' && cur.parentState === 'approved') {
		nextData = { ...cur, parentState: 'missing' };
	} else if (
		op === 'cancel_inv1' &&
		(cur.inv1Status === 'draft' || cur.inv1Status === 'approved')
	) {
		nextData = { ...cur, inv1Status: 'cancelled' };
	}
	if (nextData === null) return;
	const target = nextData;
	const nextTable = { ...poTable };
	const res = atomicUpdate(nextTable, 'po1', row.revision, (): PoGroup => target);
	if (res.kind === 'committed') poTable = nextTable;
}

/** Three-way match obeys exact trichotomy, excludes cancelled items, and CAS prevents silent over-invoicing. */
export function threeWayMatchExactTrichotomyAndCasSafe() {
	const row = getRow(poTable, 'po1');
	if (row === undefined) return false;
	const g = row.data;
	const verdicts = evaluateGroup(g);

	const directUnlinked = evaluateThreeWayMatch({
		doc_type: 'invoice',
		total_amount: '40.00',
		parent: { kind: 'unlinked' }
	});
	const groupUnlinked = reconcileThreeWayMatchGroup({
		parent: null,
		doc_type: 'invoice',
		children: [
			{
				id: 'u1',
				doc_type: 'invoice',
				status: 'draft',
				total_amount: '40.00',
				parent_document_id: null
			}
		]
	});
	if (
		directUnlinked.match_status !== 'unmatched' ||
		groupUnlinked.get('u1')?.match_status !== 'unmatched'
	)
		return false;

	const approvedSum =
		(g.inv1Status === 'approved' ? g.inv1Amt : 0) + (g.inv2Status === 'approved' ? g.inv2Amt : 0);
	if (g.parentState === 'approved' && approvedSum > 100) return false;

	const active1 = g.inv1Status === 'draft' || g.inv1Status === 'approved';
	const active2 = g.inv2Status === 'draft' || g.inv2Status === 'approved';
	const activeSum = (active1 ? g.inv1Amt : 0) + (active2 ? g.inv2Amt : 0);
	const expectedActive =
		g.parentState !== 'approved'
			? 'unmatched'
			: activeSum > 100
				? 'variance'
				: activeSum === 100
					? 'matched'
					: 'partial';

	const v1 = verdicts.get('inv1');
	const v2 = verdicts.get('inv2');
	if (g.inv1Status === 'cancelled' && v1?.match_status !== 'unmatched') return false;
	if (g.inv2Status === 'cancelled' && v2?.match_status !== 'unmatched') return false;
	if (active1 && v1?.match_status !== expectedActive) return false;
	if (active2 && v2?.match_status !== expectedActive) return false;
	return true;
}
