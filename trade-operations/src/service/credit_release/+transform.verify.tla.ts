// Direct-import formal verification of Trade Operations credit release transform rules (`./+service.ts`).
// Proves approving hash/limit re-validation, sync hash supersession, and member request/route/slot gating.
import type { Actor } from '@norbital-ai/fuselage';
import type { Id } from '@norbital-ai/fuselage/pure';
import {
	creditReleaseUpdateMode,
	creditReleaseUpdateParties,
	planCreditReleaseMemberUpdates,
	planCreditReleaseSyncUpdates,
	planCreditReleaseUpdates,
	selectedDeliveriesOf,
	validateCreditReleaseApproving,
	type CreditReleaseApprovingRow,
	type CreditReleaseDeliveryItem
} from './+service.ts';

const isTestId = <T extends string>(raw: string): raw is Id<T> => raw.length > 0;
const testId = <T extends string>(raw: string): Id<T> => {
	if (!isTestId<T>(raw)) throw new RangeError('Empty test id');
	return raw;
};

type RouteKind = 'one_time' | 'permanent';
type HashState = 'same' | 'changed';
type LimitState = 'fits' | 'lowered' | 'too_small';

let routeKind: RouteKind = 'one_time';
let hashState: HashState = 'same';
let limitState: LimitState = 'fits';

export function setTransformCase(r: RouteKind, h: HashState, l: LimitState) {
	routeKind = r;
	hashState = h;
	limitState = l;
}

/** Credit release approving checks, sync supersession, and member approval validation stay sound. */
export function creditReleaseTransformsSound() {
	const partyId = testId<'parties'>('party-1');
	const syncActor: Actor = {
		kind: 'system',
		run: testId<'sys_run'>('run-1'),
		by: {
			sync: 'credit_releases.sync.kingdee',
			instance: testId<'sys_integration'>('int-1')
		}
	};
	const memberActor: Actor = {
		kind: 'member',
		id: testId<'sys_user'>('user-1'),
		email: null,
		phone: null,
		external: false,
		teams: [],
		team_path: [],
		admin: false,
		party: null
	};
	if (
		creditReleaseUpdateMode(true, syncActor) !== 'approving' ||
		creditReleaseUpdateMode(false, syncActor) !== 'sync' ||
		creditReleaseUpdateMode(false, memberActor) !== 'member'
	)
		return false;

	const delivery: CreditReleaseDeliveryItem = {
		fid: '101',
		bill_number: 'DO-101',
		block_reasons: ['over_limit'],
		content_hash: hashState === 'same' ? 'h1' : 'h2',
		status: 'blocked'
	};
	const selected = selectedDeliveriesOf([delivery], ['101']);
	if (selected.length !== 1) return false;

	const approvedBefore: CreditReleaseApprovingRow = {
		party: partyId,
		source_status: 'blocked',
		approval_status: 'approved',
		route: routeKind,
		raise_from: routeKind === 'permanent' ? '100.00' : null,
		raise_to: routeKind === 'permanent' ? (limitState === 'too_small' ? '110.00' : '200.00') : null,
		deliveries: [delivery],
		delivery_amounts: [{ fid: '101', amount: '50.00' }],
		approved_fids: ['101'],
		approved_hashes: [{ fid: '101', hash: 'h1' }]
	};

	const creditSnap = {
		party: partyId,
		credit_limit: limitState === 'lowered' ? '90.00' : '100.00',
		credit_used: '80.00'
	};

	const approving = validateCreditReleaseApproving([approvedBefore], [creditSnap]);
	const approvingChanges = [
		{
			before: approvedBefore,
			set: {},
			after: {
				party: partyId,
				source_status: 'blocked' as const,
				approval_status: 'approved' as const,
				route: routeKind
			}
		}
	];
	const approvingParties = creditReleaseUpdateParties('approving', approvingChanges);
	if (approvingParties.length !== (routeKind === 'permanent' ? 1 : 0)) return false;
	const approvingDispatched = planCreditReleaseUpdates('approving', approvingChanges, [creditSnap]);
	if (approvingDispatched.ok !== approving.ok) return false;
	if (!approvingDispatched.ok && !approving.ok && approvingDispatched.key !== approving.key)
		return false;
	if (hashState === 'changed') {
		if (approving.ok || approving.key !== 'errors.credit_release_changed') return false;
	} else if (routeKind === 'permanent' && limitState !== 'fits') {
		if (approving.ok || approving.key !== 'errors.credit_release_outgrown') return false;
	} else if (!approving.ok) {
		return false;
	}

	const syncChanges = [
		{
			before: approvedBefore,
			set: { deliveries: [delivery] },
			after: {
				party: partyId,
				source_status: 'blocked' as const,
				approval_status: 'approved' as const,
				route: routeKind
			}
		}
	];
	if (creditReleaseUpdateParties('sync', syncChanges).length !== 0) return false;
	const syncPlan = planCreditReleaseSyncUpdates(syncChanges);
	const syncDispatched = planCreditReleaseUpdates('sync', syncChanges, []);
	if (!syncPlan.ok || !syncDispatched.ok) return false;
	const superseded = syncPlan.sets[0]?.approval_status === 'none';
	if (superseded !== (hashState === 'changed')) return false;
	if ((syncDispatched.sets[0]?.approval_status === 'none') !== superseded) return false;

	const openBefore: CreditReleaseApprovingRow = {
		...approvedBefore,
		approval_status: 'none',
		route: null,
		raise_from: null,
		raise_to: null,
		approved_fids: null,
		approved_hashes: null
	};
	const memberChanges = [
		{
			before: openBefore,
			set: {
				approval_status: 'approved' as const,
				route: routeKind,
				...(routeKind === 'permanent' && limitState === 'too_small' ? { raise_to: '110.00' } : {})
			},
			after: {
				party: partyId,
				source_status: 'blocked' as const,
				approval_status: 'approved' as const,
				route: routeKind
			}
		}
	];
	if (creditReleaseUpdateParties('member', memberChanges).length !== 1) return false;
	const memberPlan = planCreditReleaseMemberUpdates(memberChanges, [creditSnap]);
	const memberDispatched = planCreditReleaseUpdates('member', memberChanges, [creditSnap]);
	if (memberPlan.ok !== memberDispatched.ok) return false;
	if (routeKind === 'permanent' && limitState === 'too_small') {
		return !memberPlan.ok && memberPlan.key === 'errors.credit_release_outgrown';
	}
	if (!memberPlan.ok) return false;
	const nextSet = memberPlan.sets[0];
	if (nextSet === undefined) return false;
	if (routeKind === 'one_time') return nextSet.raise_from === null && nextSet.raise_to === null;
	return nextSet.raise_from === creditSnap.credit_limit && nextSet.raise_to === '130.00';
}
