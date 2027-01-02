// Direct-import formal verification of `./+service.ts` write guards (`classifyLineUpdatePreflight`, `classifyLineTransfer`, `validateReleaseReview`, `validateLineDeletes`).
import type { Id } from '@norbital-ai/fuselage/pure';
import {
	classifyLineTransfer,
	classifyLineUpdatePreflight,
	validateLineDeletes,
	validateReleaseReview,
	type AssessableOrder,
	type ReservedLineChange
} from './+service.ts';

type TransferKind = 'balanced' | 'unbalanced' | 'cross_warehouse' | 'non_own_drop' | 'extra_field';
type ReleaseKind = 're_audit' | 'new_approval' | 'invalid_status';
type DeleteCase = 'ok' | 'archived' | 'kingdee_ended' | 'shipped';

let transferKind: TransferKind = 'balanced';
let releaseKind: ReleaseKind = 'new_approval';
let deleteCase: DeleteCase = 'ok';
let isSync = false;

export function setTransferCase(t: TransferKind) {
	transferKind = t;
	releaseKind = 'new_approval';
	deleteCase = 'ok';
	isSync = false;
}

export function setReleaseDeleteCase(r: ReleaseKind, d: DeleteCase, sync: boolean) {
	transferKind = 'balanced';
	releaseKind = r;
	deleteCase = d;
	isSync = sync;
}

const isTestId = <T extends string>(raw: string): raw is Id<T> => raw.length > 0;
const testId = <T extends string>(raw: string): Id<T> => {
	if (!isTestId<T>(raw)) throw new RangeError('Empty test id');
	return raw;
};

/** Line transfer preflight + per-warehouse balance guards enforce ownership and zero-sum conservation. */
export function lineTransferPreflightAndBalanceSound() {
	const u1 = testId<'sys_user'>('u1');
	const u2 = testId<'sys_user'>('u2');
	const o1 = testId<'orders'>('o1');
	const o2 = testId<'orders'>('o2');
	const p1 = testId<'products'>('p1');
	const w1 = testId<'warehouses'>('w1');
	const w2 = testId<'warehouses'>('w2');

	const orders: readonly AssessableOrder[] = [
		{ id: o1, direction: 'sales', owner: u1, kingdee: null, warehouse: w1 },
		{
			id: o2,
			direction: 'sales',
			owner: u2,
			kingdee: null,
			warehouse: transferKind === 'cross_warehouse' ? w2 : w1
		}
	];
	const own = (o: { readonly owner: Id<'sys_user'> }) => o.owner === u1;

	const changes: readonly ReservedLineChange[] =
		transferKind === 'non_own_drop'
			? [
					{
						before: { order: o2, product: p1, unit: 't', reserved: '5' },
						set: { reserved: '2' },
						after: { reserved: '2' }
					},
					{
						before: { order: o1, product: p1, unit: 't', reserved: '0' },
						set: { reserved: '3' },
						after: { reserved: '3' }
					}
				]
			: [
					{
						before: { order: o1, product: p1, unit: 't', reserved: '5' },
						set:
							transferKind === 'extra_field'
								? { reserved: '2', quantity: '10' }
								: { reserved: '2' },
						after: { reserved: '2' }
					},
					{
						before: { order: o2, product: p1, unit: 't', reserved: '0' },
						set: { reserved: transferKind === 'unbalanced' ? '4' : '3' },
						after: { reserved: transferKind === 'unbalanced' ? '4' : '3' }
					}
				];

	const pre = classifyLineUpdatePreflight(changes, orders, own);
	if (transferKind === 'non_own_drop' || transferKind === 'extra_field') {
		return pre.kind === 'outside';
	}
	if (pre.kind !== 'check_transfer') return false;
	const result = classifyLineTransfer(changes, orders, [
		{ id: w1, group_code: 'G1' },
		{ id: w2, group_code: 'G1' }
	]);
	if (transferKind === 'balanced') return result.kind === 'balanced';
	if (transferKind === 'cross_warehouse')
		return result.kind === 'invalid' && result.key === 'errors.give_region_mismatch';
	return result.kind === 'invalid' && result.key === 'errors.give_unbalanced';
}

/** Credit release review validation holds; an archived, ended or shipped line's delete is refused, but to Kingdee's feed. */
export function releaseReviewAndLineDeleteGuardsSound() {
	const review = validateReleaseReview([
		releaseKind === 're_audit'
			? {
					before: { source_status: 'blocked', approval_status: 'approved' },
					after: { approval_status: 'approved' },
					set: { audit_asked_at: '2026-06-15T00:00:00.000Z' }
				}
			: releaseKind === 'new_approval'
				? {
						before: { source_status: 'blocked', approval_status: 'none' },
						after: { approval_status: 'approved' },
						set: { approval_status: 'approved', route: 'one_time' }
					}
				: {
						before: { source_status: 'released', approval_status: 'none' },
						after: { approval_status: 'approved' },
						set: { approval_status: 'approved' }
					}
	]);
	if (releaseKind === 're_audit' && review.kind !== 'allow') return false;
	if (releaseKind === 'new_approval' && review.kind !== 'approve') return false;
	if (releaseKind === 'invalid_status' && review.kind !== 'refuse') return false;

	const fault = validateLineDeletes(
		[{ shipped_quantity: deleteCase === 'shipped' ? '1' : '0' }],
		[
			{
				archived: deleteCase === 'archived',
				kingdee:
					deleteCase === 'kingdee_ended'
						? { status: 'void', closed: false }
						: { status: 'issued', closed: false }
			}
		],
		isSync
	);
	if (isSync) return fault === null;
	if (deleteCase === 'archived') return fault === 'errors.order_archived';
	if (deleteCase === 'kingdee_ended') return fault === 'errors.kingdee_ended';
	if (deleteCase === 'shipped') return fault === 'errors.line_shipped';
	return fault === null;
}
