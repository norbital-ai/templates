// Direct-import formal verification of Trade Operations `src/service/order_groups/+service.ts`.
// Proves parent-order guards (archived, Kingdee sealed draft, Kingdee ended), initial source_key pinning,
// expired-batch revival detection, and carried reservation-release wrapping.
import { PlainDate, type Id } from '@norbital-ai/fuselage/pure';
import {
	orderGroupUpdateResult,
	planOrderGroupCreates,
	planOrderGroupUpdates,
	type OrderGroupOrderRow
} from './+service.ts';

const isTestId = <T extends string>(raw: string): raw is Id<T> => raw.length > 0;
const testId = <T extends string>(raw: string): Id<T> => {
	if (!isTestId<T>(raw)) throw new RangeError('Empty test id');
	return raw;
};

type ParentState = 'open' | 'archived' | 'sealed_draft' | 'ended';
type DateMove = 'none' | 'past_to_future' | 'future_to_future';

let parentState: ParentState = 'open';
let isSystem = false;
let dateMove: DateMove = 'past_to_future';
let hadSourceKey = false;

export function setOrderGroupCase(p: ParentState, sys: boolean, move: DateMove, hasKey: boolean) {
	parentState = p;
	isSystem = sys;
	dateMove = move;
	hadSourceKey = hasKey;
}

/** Order group create/update guards, Kingdee source_key backfill, and expired-batch unreserve rules stay sound. */
export function orderGroupRulesSound() {
	const ordId = testId<'orders'>('ord-1');
	const grpId = testId<'order_groups'>('grp-1');
	const lineId = testId<'order_lines'>('line-1');
	const past = PlainDate.unsafe('2026-06-01');
	const today = PlainDate.unsafe('2026-06-15');
	const future = PlainDate.unsafe('2026-06-20');
	const later = PlainDate.unsafe('2026-06-25');

	const order: OrderGroupOrderRow = {
		id: ordId,
		archived: parentState === 'archived',
		linked: parentState === 'ended',
		source_order_key: parentState === 'sealed_draft' ? 'kingdee:SO:1' : 'local-1',
		kingdee:
			parentState === 'ended'
				? {
						fid: 'f1',
						reference: 'SO-1',
						version: '1',
						status: 'void',
						closed: false,
						exchange_rate: '1'
					}
				: null
	};

	const created = planOrderGroupCreates(
		[{ after: { order: ordId }, set: {} }],
		[order],
		isSystem,
		() => 'fresh-group-key'
	);
	if (parentState === 'archived') {
		if (created.ok || created.key !== 'errors.order_archived') return false;
	} else if (parentState === 'sealed_draft' && !isSystem) {
		if (created.ok || created.key !== 'errors.evidence_sealed') return false;
	} else if (parentState === 'ended' && !isSystem) {
		if (created.ok || created.key !== 'errors.kingdee_ended') return false;
	} else if (!created.ok || created.sets[0]?.source_key !== 'fresh-group-key') {
		return false;
	}

	const beforeDate = dateMove === 'past_to_future' ? past : future;
	const nextDate = dateMove === 'none' ? undefined : dateMove === 'past_to_future' ? future : later;
	const updated = planOrderGroupUpdates(
		[
			{
				before: {
					id: grpId,
					order: ordId,
					estimated_delivery_date: beforeDate,
					source_key: hadSourceKey ? 'existing-key' : null
				},
				set: nextDate === undefined ? {} : { estimated_delivery_date: nextDate }
			}
		],
		[order],
		isSystem,
		today
	);

	if (parentState === 'archived') {
		return !updated.ok && updated.key === 'errors.order_archived';
	}
	if (parentState === 'sealed_draft' && !isSystem) {
		return !updated.ok && updated.key === 'errors.evidence_sealed';
	}
	if (parentState === 'ended' && !isSystem && dateMove !== 'none') {
		return (
			!updated.ok &&
			updated.key === 'errors.kingdee_ended' &&
			updated.field === 'estimated_delivery_date'
		);
	}
	if (!updated.ok) return false;

	const expectPinned = dateMove !== 'none' && !hadSourceKey;
	if (expectPinned && updated.sets[0]?.source_key !== beforeDate) return false;
	if (!expectPinned && updated.sets[0]?.source_key !== undefined) return false;

	const expectRevived = dateMove === 'past_to_future';
	if (expectRevived && (updated.revived.length !== 1 || updated.revived[0] !== grpId)) return false;
	if (!expectRevived && updated.revived.length !== 0) return false;

	const result = orderGroupUpdateResult(
		updated.sets,
		expectRevived ? [{ id: lineId, revision: 2 }] : []
	);
	if (!expectRevived) return Array.isArray(result) && result.length === 1;
	return (
		'sets' in result &&
		result.with.order_lines.update.length === 1 &&
		result.with.order_lines.update[0]?.set.reserved === '0.000'
	);
}
