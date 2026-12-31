// Direct-import formal verification of `./+service.ts` model-effect event derivation and header-fact formatting.
// Proves credit release update event selection, system null-fill suppression, header fact lookup/formatting,
// and nested order-line snapshot planning and lifecycle event merging.
import { Instant, PlainDate, type Id } from '@norbital-ai/fuselage/pure';
import {
	buildOrderUpdateEffectEvents,
	creditReleaseUpdateEvents,
	formatOrderHeaderFacts,
	planEditedOrderLineSnapshot,
	planOrderHeaderFactLookups,
	type CreditReleaseUpdateEffectChange,
	type OrderHeaderFactRow,
	type OrderUpdateEffectLine,
	type OrderUpdateEffectRow
} from './+service.ts';

type CreditTransition = 'approved_subset' | 'superseded' | 'newly_bypassed' | 'newly_blocked';
type HeaderCase = 'system_null_fill' | 'owner_and_wh' | 'trade_only' | 'none';
type OrderEffectCase = 'header_and_lines' | 'sent_and_ended' | 'archived' | 'restored';

let creditTransition: CreditTransition = 'approved_subset';
let headerCase: HeaderCase = 'owner_and_wh';
let orderEffectCase: OrderEffectCase = 'header_and_lines';

export function setCreditTransition(c: CreditTransition) {
	creditTransition = c;
}

export function setHeaderAndEffectCase(h: HeaderCase, e: OrderEffectCase) {
	headerCase = h;
	orderEffectCase = e;
}

const isTestId = <T extends string>(raw: string): raw is Id<T> => raw.length > 0;
const testId = <T extends string>(raw: string): Id<T> => {
	if (!isTestId<T>(raw)) throw new RangeError('Empty test id');
	return raw;
};

/** Credit release update effects emit exact approval/supersession/bypass/block notices without duplicates. */
export function creditReleaseUpdateEventsSound() {
	const cr1 = testId<'credit_releases'>('cr1');
	const p1 = testId<'parties'>('p1');
	const o1 = testId<'orders'>('o1');
	const t2 = Instant.unsafe('2026-06-15T10:05:00.000Z');

	const baseDelivery1 = {
		fid: 'f1',
		bill_number: 'DO-1',
		order: o1,
		order_number: 'SO-1',
		block_reasons: ['over_limit' as const],
		content_hash: 'h1',
		status: 'blocked' as const
	};
	const baseDelivery2 = {
		fid: 'f2',
		bill_number: 'DO-2',
		order: o1,
		order_number: 'SO-1',
		block_reasons: ['overdue' as const],
		content_hash: 'h2',
		status: 'blocked' as const
	};

	const baseAfter: CreditReleaseUpdateEffectChange['after'] = {
		id: cr1,
		revision: 2,
		party: p1,
		currency: 'CNY',
		route: 'one_time',
		raise_from: null,
		raise_to: null,
		bill_numbers: 'DO-1, DO-2',
		released_by: null,
		source_status: 'blocked',
		approval_status: 'none',
		approved_fids: null,
		deliveries: [baseDelivery1, baseDelivery2],
		updated_at: t2
	};

	const change: CreditReleaseUpdateEffectChange =
		creditTransition === 'approved_subset'
			? {
					before: {
						source_status: 'blocked',
						approval_status: 'none',
						deliveries: [baseDelivery1, baseDelivery2]
					},
					after: { ...baseAfter, approval_status: 'approved', approved_fids: ['f1'] }
				}
			: creditTransition === 'superseded'
				? {
						before: {
							source_status: 'blocked',
							approval_status: 'approved',
							deliveries: [baseDelivery1, baseDelivery2]
						},
						after: { ...baseAfter, approval_status: 'none' }
					}
				: creditTransition === 'newly_bypassed'
					? {
							before: {
								source_status: 'blocked',
								approval_status: 'none',
								deliveries: [baseDelivery1, { ...baseDelivery2, status: 'bypassed' }]
							},
							after: {
								...baseAfter,
								deliveries: [
									{ ...baseDelivery1, status: 'bypassed' },
									{ ...baseDelivery2, status: 'bypassed' }
								]
							}
						}
					: {
							before: {
								source_status: 'blocked',
								approval_status: 'none',
								deliveries: [baseDelivery1]
							},
							after: { ...baseAfter, deliveries: [baseDelivery1, baseDelivery2] }
						};

	const events = creditReleaseUpdateEvents([change]);
	if (creditTransition === 'approved_subset') {
		return (
			events.length === 1 &&
			events[0]?.action === 'credit_approved' &&
			events[0].deliveries.length === 1 &&
			events[0].deliveries[0]?.fid === 'f1' &&
			events[0].at === t2
		);
	}
	if (creditTransition === 'superseded') {
		return (
			events.length === 1 &&
			events[0]?.action === 'credit_superseded' &&
			events[0].deliveries.length === 2
		);
	}
	if (creditTransition === 'newly_bypassed') {
		return (
			events.length === 1 &&
			events[0]?.action === 'credit_bypassed' &&
			events[0].deliveries.length === 1 &&
			events[0].deliveries[0]?.fid === 'f1'
		);
	}
	return (
		events.length === 1 &&
		events[0]?.action === 'credit_blocked' &&
		events[0].deliveries.length === 1 &&
		events[0].deliveries[0]?.fid === 'f2'
	);
}

/** Order header fact planning/formatting and nested line-edit event merging are exact and deterministic. */
export function orderHeaderFactsAndUpdateEffectEventsSound() {
	const o1 = testId<'orders'>('o1');
	const l1 = testId<'order_lines'>('l1');
	const l2 = testId<'order_lines'>('l2');
	const pt1 = testId<'parties'>('pt1');
	const u1 = testId<'sys_user'>('u1');
	const u2 = testId<'sys_user'>('u2');
	const wh1 = testId<'warehouses'>('wh1');
	const wh2 = testId<'warehouses'>('wh2');
	const pr1 = testId<'products'>('pr1');
	const day = PlainDate.unsafe('2026-06-15');
	const t0 = Instant.unsafe('2026-06-15T09:00:00.000Z');
	const t1 = Instant.unsafe('2026-06-15T10:00:00.000Z');
	const t2 = Instant.unsafe('2026-06-15T10:05:00.000Z');

	const baseHeader: OrderHeaderFactRow = {
		direction: 'sales',
		party: pt1,
		party_name: 'Acme',
		owner: u1,
		owner_name: 'Alice',
		warehouse: headerCase === 'system_null_fill' ? null : wh1,
		ordered_on: day,
		estimated_delivery_date: null,
		currency: 'CNY',
		tax_inclusive: true,
		payment_method: null,
		order_source: null,
		payment_terms: null,
		payment_time: null,
		trade: { kind: 'domestic' },
		contact: null,
		party_order_no: null,
		delivery_address: null,
		logistics_handler: null,
		contract_remarks: null
	};
	const nextHeader: OrderHeaderFactRow =
		headerCase === 'system_null_fill'
			? { ...baseHeader, warehouse: wh1 }
			: headerCase === 'owner_and_wh'
				? { ...baseHeader, owner: u2, owner_name: 'Bob', warehouse: wh2 }
				: headerCase === 'trade_only'
					? { ...baseHeader, trade: { kind: 'foreign', shipping_terms: 'fob' } }
					: baseHeader;

	const headerChange = [{ before: baseHeader, after: nextHeader }];
	const plan = planOrderHeaderFactLookups(headerChange, headerCase === 'system_null_fill');
	const names = new Map<string, string | null>([
		[u1, 'Alice'],
		[u2, 'Bob'],
		[wh1, 'South WH'],
		[wh2, 'East WH']
	]);
	const formatted = formatOrderHeaderFacts(headerChange, plan.edits, names);

	if (headerCase === 'system_null_fill' || headerCase === 'none') {
		if (plan.warehouses.length !== 0 || formatted[0] !== null) return false;
	} else if (headerCase === 'owner_and_wh') {
		if (
			plan.members.length !== 2 ||
			plan.warehouses.length !== 2 ||
			formatted[0]?.length !== 2 ||
			formatted[0][0] !== 'Alice → Bob' ||
			formatted[0][1] !== 'South WH → East WH'
		)
			return false;
	} else if (headerCase === 'trade_only') {
		if (formatted[0] === null || formatted[0]?.length !== 0) return false;
	}

	const baseEffectOrder: OrderUpdateEffectRow = {
		id: o1,
		revision: 1,
		owner: u1,
		linked: false,
		archived: orderEffectCase === 'restored',
		kingdee: null,
		created_at: t0,
		updated_at: t1
	};
	const afterEffectOrder: OrderUpdateEffectRow =
		orderEffectCase === 'header_and_lines'
			? { ...baseEffectOrder, revision: 2, owner: u2, updated_at: t2 }
			: orderEffectCase === 'sent_and_ended'
				? {
						...baseEffectOrder,
						revision: 2,
						linked: true,
						kingdee: {
							fid: 'f1',
							reference: 'SO-1',
							version: '1',
							status: 'issued',
							closed: true,
							exchange_rate: '1'
						},
						updated_at: t2
					}
				: orderEffectCase === 'archived'
					? { ...baseEffectOrder, revision: 2, archived: true, updated_at: t2 }
					: { ...baseEffectOrder, revision: 2, archived: false, updated_at: t2 };

	const effectChanges = [{ before: baseEffectOrder, after: afterEffectOrder }];
	const factsForEffect = orderEffectCase === 'header_and_lines' ? [['Alice → Bob']] : [null];
	const currLine1: OrderUpdateEffectLine = {
		id: l1,
		order: o1,
		product: pr1,
		product_name: 'Resin A',
		quantity: '2000',
		unit: 'kg',
		unit_price: '10',
		discount_pct: '0',
		tax_rate: '13',
		packaging: null,
		purchase_order_no: null,
		created_at: t0,
		updated_at: t2
	};
	const currLine2: OrderUpdateEffectLine = {
		...currLine1,
		id: l2,
		product_name: 'Resin B',
		quantity: '1000',
		created_at: t2,
		updated_at: t2
	};
	const prevLine1 = { ...currLine1, quantity: '1000' };

	const snap = planEditedOrderLineSnapshot(effectChanges, factsForEffect, [currLine1, currLine2]);
	if (orderEffectCase === 'header_and_lines') {
		if (
			snap.editedLineIds.length !== 1 ||
			snap.editedLineIds[0] !== l1 ||
			snap.earliestBefore !== t1
		)
			return false;
	} else if (snap.editedLineIds.length !== 0 || snap.earliestBefore !== undefined) {
		return false;
	}

	const { events, endedOrderIds } = buildOrderUpdateEffectEvents(
		effectChanges,
		factsForEffect,
		[currLine1, currLine2],
		[prevLine1]
	);

	if (orderEffectCase === 'header_and_lines') {
		return (
			endedOrderIds.length === 0 &&
			events.length === 1 &&
			events[0]?.action === 'edited' &&
			events[0].former_owner === u1 &&
			events[0].facts?.length === 3
		);
	}
	if (orderEffectCase === 'sent_and_ended') {
		return (
			endedOrderIds.length === 1 &&
			endedOrderIds[0] === o1 &&
			events.some((e) => e.action === 'sent') &&
			events.some((e) => e.action === 'ended')
		);
	}
	if (orderEffectCase === 'archived') {
		return endedOrderIds.length === 0 && events.length === 1 && events[0]?.action === 'archived';
	}
	return endedOrderIds.length === 0 && events.length === 1 && events[0]?.action === 'restored';
}
