// Formal verification of Trade Operations order state machine (`./+service.ts`).
// Directly exercises `orderState`, `orderAllows`, `orderFormLock`, `canDeleteOrderLine`, `kingdeeEnded`, and `worstSync`.
import {
	canDeleteOrderLine,
	kingdeeEnded,
	orderAllows,
	orderFormLock,
	orderState,
	worstSync,
	type OrderFacts
} from './+service.ts';

type KingdeeStatus = 'none' | 'draft' | 'issued' | 'void';
type SyncState = 'none' | 'pending' | 'ok' | 'failed';
type ShippedQty = 0 | 1 | 2;

export let linked = false;
export let archived = false;
export let kingdeeStatus: KingdeeStatus = 'none';
export let kingdeeClosed = false;
export let ownerVerified = true;
export let sync: SyncState = 'none';
export let shipped: ShippedQty = 0;

function currentFacts(): OrderFacts {
	return {
		linked,
		archived,
		kingdee:
			kingdeeStatus === 'none'
				? null
				: {
						status: kingdeeStatus,
						closed: kingdeeClosed,
						owner_verified: ownerVerified
					},
		sync: sync === 'none' ? undefined : sync
	};
}

export function sendToKingdee() {
	if (orderAllows(currentFacts(), 'send')) {
		linked = true;
		sync = 'pending';
	}
}

export function syncResult(
	outcome: 'ok_draft' | 'ok_audited_verified' | 'ok_audited_unverified' | 'failed'
) {
	if (linked && !archived && !kingdeeEnded(currentFacts())) {
		if (outcome === 'failed') {
			sync = 'failed';
		} else if (outcome === 'ok_draft') {
			sync = 'ok';
			kingdeeStatus = 'draft';
		} else if (outcome === 'ok_audited_verified') {
			sync = 'ok';
			kingdeeStatus = 'issued';
			ownerVerified = true;
		} else {
			sync = 'ok';
			kingdeeStatus = 'issued';
			ownerVerified = false;
		}
	}
}

export function approveInKingdee() {
	if (orderAllows(currentFacts(), 'approve')) {
		kingdeeStatus = 'issued';
		sync = 'ok';
	}
}

export function shipGoods() {
	if (orderState(currentFacts()) === 'audited' && shipped < 2) {
		shipped = shipped === 0 ? 1 : 2;
	}
}

export function voidInKingdee() {
	if (orderAllows(currentFacts(), 'void')) {
		kingdeeStatus = 'void';
		sync = 'ok';
	}
}

export function closeInKingdee() {
	if (orderAllows(currentFacts(), 'close')) {
		kingdeeClosed = true;
		sync = 'ok';
	}
}

export function archiveOrder() {
	if (orderAllows(currentFacts(), 'archive')) {
		archived = true;
	}
}

export function restoreOrder() {
	if (orderAllows(currentFacts(), 'restore')) {
		archived = false;
	}
}

/** Archived orders never allow edits, approvals, or sends and always carry the archive lock. */
export function archivedAlwaysLocked() {
	const facts = currentFacts();
	if (!archived) return true;
	return (
		orderState(facts) === 'archived' &&
		!orderAllows(facts, 'edit') &&
		!orderAllows(facts, 'approve') &&
		!orderAllows(facts, 'send') &&
		orderFormLock(facts) === 'component.order_archived'
	);
}

/** Once Kingdee voids or closes an order (and it is not archived), edits are permanently refused. */
export function kingdeeEndedNeverEditable() {
	const facts = currentFacts();
	if (archived || !linked || !kingdeeEnded(facts)) return true;
	const st = orderState(facts);
	return (
		(st === 'void' || st === 'closed') &&
		!orderAllows(facts, 'edit') &&
		orderFormLock(facts) === 'errors.kingdee_ended'
	);
}

/** A line with any shipped quantity is never deletable in any order state. */
export function shippedLineNeverDeletable() {
	if (shipped === 0) return true;
	return !canDeleteOrderLine(currentFacts(), shipped);
}

/** Approval is permitted iff unaudited, and `worstSync` always prioritizes `failed` over `pending`. */
export function onlyUnauditedAllowsApproveAndWorstSyncMonotone() {
	const facts = currentFacts();
	const s = sync === 'none' ? undefined : sync;
	const worst = worstSync(['ok', s]);
	if (s === 'failed' && worst !== 'failed') return false;
	if (s === 'pending' && worst !== 'pending') return false;
	if (linked && !archived && !kingdeeEnded(facts) && s !== 'failed') {
		if (orderState({ ...facts, kingdee_action: 'close' }) !== 'sending') return false;
	}
	return orderAllows(facts, 'approve') === (orderState(facts) === 'unaudited');
}
