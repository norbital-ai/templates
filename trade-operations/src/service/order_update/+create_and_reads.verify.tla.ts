// Direct-import formal verification of `./+service.ts` create lookup/evaluation, sync actor detection,
// sealed Kingdee draft checks, confirming read planning, and carried reservation-release result wrapping.
import { PlainDate, type Id } from '@norbital-ai/fuselage/pure';
import type { Actor, InstanceId } from '@norbital-ai/fuselage';
import {
	collectOrderCreateLookups,
	evaluateOrderCreates,
	hasSealedKingdeeDraft,
	isOrderSyncActor,
	orderUpdateTransformResult,
	planConfirmingReads,
	type OrderCreateChange,
	type OrderCreateRow
} from './+service.ts';

const isTestId = <T extends string>(raw: string): raw is Id<T> => raw.length > 0;
const testId = <T extends string>(raw: string): Id<T> => {
	if (!isTestId<T>(raw)) throw new RangeError('Empty test id');
	return raw;
};
const isTestLedger = (raw: string): raw is InstanceId<'kingdee'> => raw.length > 0;
const testLedger = (raw: string): InstanceId<'kingdee'> => {
	if (!isTestLedger(raw)) throw new RangeError('Empty test ledger');
	return raw;
};

type CreateCase =
	| 'ok_auto_handler'
	| 'sealed_field'
	| 'missing_warehouse'
	| 'missing_terms'
	| 'archived_terms'
	| 'bad_contact'
	| 'bad_handler';
type ConfirmReadCase = 'refuse_sales' | 'warn_sales' | 'refuse_purchasing';

let createCase: CreateCase = 'ok_auto_handler';
let confirmReadCase: ConfirmReadCase = 'refuse_sales';
let hasHolding = false;

export function setCreateCase(c: CreateCase) {
	createCase = c;
}

export function setConfirmAndHoldingCase(r: ConfirmReadCase, h: boolean) {
	confirmReadCase = r;
	hasHolding = h;
}

/** Order create lookups, validation/defaulting, sync/sealed checks, and confirming read planning stay sound. */
export function orderCreatesAndConfirmReadsSound() {
	const ledger = testLedger('k1');
	const ordId = testId<'orders'>('ord-1');
	const lineId = testId<'order_lines'>('line-1');
	const partyId = testId<'parties'>('party-1');
	const otherPartyId = testId<'parties'>('party-2');
	const contactId = testId<'contacts'>('ct-1');
	const foreignContactId = testId<'contacts'>('ct-2');
	const whId = testId<'warehouses'>('wh-1');
	const settleId = testId<'settlements'>('set-1');
	const prodId = testId<'products'>('prod-1');
	const brandId = testId<'brands'>('brand-1');
	const ownerId = testId<'sys_user'>('u-owner');
	const logId = testId<'sys_user'>('u-log');
	const nonLogId = testId<'sys_user'>('u-other');
	const logTeam = testId<'sys_team'>('t-log');
	const day = PlainDate.unsafe('2026-06-15');

	const syncActor: Actor = {
		kind: 'system',
		run: testId<'sys_run'>('r1'),
		by: {
			sync: 'orders.sync.kingdee',
			instance: testId<'sys_integration'>('int-1')
		}
	};
	const autoActor: Actor = {
		kind: 'system',
		run: testId<'sys_run'>('r2'),
		by: { automation: 'warnings' }
	};
	const memberActor: Actor = {
		kind: 'member',
		id: ownerId,
		email: null,
		phone: null,
		external: false,
		teams: [],
		team_path: [],
		admin: false,
		party: null
	};
	if (!isOrderSyncActor(syncActor) || isOrderSyncActor(autoActor) || isOrderSyncActor(memberActor))
		return false;

	if (
		!hasSealedKingdeeDraft([{ before: { linked: false, source_order_key: 'kingdee:SO:1' } }]) ||
		hasSealedKingdeeDraft([{ before: { linked: true, source_order_key: 'kingdee:SO:1' } }]) ||
		hasSealedKingdeeDraft([{ before: { linked: false, source_order_key: 'local-1' } }])
	)
		return false;

	const baseRow: OrderCreateRow = {
		linked: false,
		direction: 'sales',
		party: partyId,
		owner: ownerId,
		warehouse: createCase === 'missing_warehouse' ? null : whId,
		payment_terms: createCase === 'missing_terms' ? null : settleId,
		contact: createCase === 'bad_contact' ? foreignContactId : null,
		logistics_handler: createCase === 'bad_handler' ? nonLogId : null,
		source_order_key: null
	};
	const change: OrderCreateChange = {
		after: baseRow,
		set: {
			...(createCase === 'sealed_field' ? { party_name: 'Injected' } : {}),
			...(createCase === 'bad_contact' ? { contact: foreignContactId } : {}),
			...(createCase === 'bad_handler' ? { logistics_handler: nonLogId } : {}),
			lines: [{ product: prodId }]
		}
	};

	const lookups = collectOrderCreateLookups([change]);
	if (createCase === 'sealed_field') {
		if (lookups.ok || lookups.key !== 'errors.save_before_confirm') return false;
	} else {
		if (!lookups.ok) return false;
		if (createCase === 'ok_auto_handler' && lookups.lineProductIds[0] !== prodId) return false;
		if (createCase === 'bad_handler' && lookups.lineProductIds.length !== 0) return false;
	}

	const evaluated = evaluateOrderCreates({
		changes: [change],
		parties: [
			{
				id: partyId,
				active: true,
				kind: 'customer',
				source: ledger,
				name: 'Acme Buyer',
				address: '10 Harbor Rd'
			}
		],
		warehouses: [
			{ id: whId, source: ledger, name: 'South WH', address: 'South Park', address_override: null }
		],
		contacts: [
			{ id: contactId, party: partyId, primary: true },
			{ id: foreignContactId, party: otherPartyId, primary: true }
		],
		settlements: [
			{ id: settleId, name: 'Net 30', active: true, archived: createCase === 'archived_terms' }
		],
		ownerUsers: [{ id: ownerId, name: 'Alice' }],
		products: [{ id: prodId, brand: brandId }],
		brandAssignments: [{ brand: { id: brandId }, profile: { user_id: { id: logId } } }],
		handlers: [{ id: logId, team: logTeam, active: true }],
		teams: [{ id: logTeam }],
		newSourceKey: () => 'generated-key'
	});

	if (createCase === 'missing_warehouse') {
		if (evaluated.ok || evaluated.key !== 'errors.warehouse_required') return false;
	} else if (createCase === 'missing_terms') {
		if (evaluated.ok || evaluated.key !== 'errors.payment_terms_required') return false;
	} else if (createCase === 'archived_terms') {
		if (evaluated.ok || evaluated.key !== 'errors.payment_terms_archived') return false;
	} else if (createCase === 'bad_handler') {
		if (evaluated.ok || evaluated.key !== 'errors.logistics_handler') return false;
	} else if (createCase === 'bad_contact') {
		if (evaluated.ok || evaluated.key !== 'errors.contact_party') return false;
	} else if (createCase === 'ok_auto_handler') {
		if (!evaluated.ok) return false;
		const out = evaluated.sets[0];
		if (
			!out ||
			out.logistics_handler !== logId ||
			out.delivery_address !== '10 Harbor Rd' ||
			out.contact !== contactId ||
			out.source_order_key !== 'generated-key' ||
			out.ledger !== ledger ||
			out.party_name !== 'Acme Buyer' ||
			out.owner_name !== 'Alice'
		)
			return false;
	}

	const confirmRead = planConfirmingReads(
		[
			{
				id: ordId,
				direction: confirmReadCase === 'refuse_purchasing' ? 'purchasing' : 'sales',
				warehouse: whId,
				currency: 'CNY',
				ordered_on: day
			}
		],
		new Map([[ordId, [{ product: prodId }, { product: prodId }]]]),
		new Map([[whId, { group_code: 'SOUTH' }]]),
		confirmReadCase === 'warn_sales' ? 'warn' : 'refuse'
	);
	if (confirmRead.productIds.length !== 1 || confirmRead.productIds[0] !== prodId) return false;
	if (confirmReadCase === 'refuse_sales') {
		if (
			confirmRead.floorQueries.length !== 1 ||
			confirmRead.floorQueries[0]?.group_code !== 'SOUTH'
		)
			return false;
	} else if (confirmRead.floorQueries.length !== 0) {
		return false;
	}

	const sets = [{ archived: true }];
	const wrapped = orderUpdateTransformResult(sets, hasHolding ? [{ id: lineId, revision: 3 }] : []);
	if (!hasHolding) return Array.isArray(wrapped) && wrapped.length === 1;
	return (
		'sets' in wrapped &&
		wrapped.with.order_lines.update.length === 1 &&
		wrapped.with.order_lines.update[0]?.set.reserved === '0.000'
	);
}
