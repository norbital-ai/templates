// Direct-import formal verification of `src/service/order_lines/+service.ts` write/transform rules.
// Proves actor authority classification, preflight evidence/product locks, create/update write evaluation,
// batch-sequence linking, purchase-link entry selection, and `give_reserved` ownership bypass rules.
import { PlainDate, type Id } from '@norbital-ai/fuselage/pure';
import type { Actor, InstanceId } from '@norbital-ai/fuselage';
import {
	buildCreatePricingInputs,
	buildCreatePurchaseLinkEntries,
	buildUpdatePricingInputs,
	buildUpdatePurchaseLinkEntries,
	classifyOrderLineActor,
	evaluateCreateOrderLines,
	evaluateUpdateOrderLines,
	validateCreateOrderLinePreflight,
	validateUpdateOrderLinePreflight,
	type CreateOrderLineSetBase,
	type UpdateOrderLineSetBase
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

type ActorMode = 'member_owner' | 'member_other' | 'sync' | 'give_reserved';
type DirectionMode = 'sales' | 'purchasing';
type WriteScenario = 'normal' | 'sealed' | 'product_change' | 'est_pay_date' | 'batch_seq';

let actorMode: ActorMode = 'member_owner';
let directionMode: DirectionMode = 'sales';
let writeScenario: WriteScenario = 'normal';

export function setWriteState(a: ActorMode, d: DirectionMode, w: WriteScenario) {
	actorMode = a;
	directionMode = d;
	writeScenario = w;
}

/** Actor classification, preflight locks, and create/update evaluation invariants hold in every reachable state. */
export function orderLinesWriteInvariantsHold(): boolean {
	const ownerId = testId<'sys_user'>('u-owner');
	const otherId = testId<'sys_user'>('u-other');
	const ledger = testLedger('k1');
	const orderId = testId<'orders'>('ord-1');
	const poId = testId<'orders'>('po-1');
	const lineId = testId<'order_lines'>('line-1');
	const prod1 = testId<'products'>('prod-1');
	const prod2 = testId<'products'>('prod-2');
	const whId = testId<'warehouses'>('wh-1');
	const grp1 = testId<'order_groups'>('grp-1');
	const grp2 = testId<'order_groups'>('grp-2');
	const day = PlainDate.make('2026-04-10');
	const due = PlainDate.make('2026-04-20');

	const memberActor = (id: Id<'sys_user'>): Actor => ({
		kind: 'member',
		id,
		email: null,
		phone: null,
		external: false,
		teams: [],
		team_path: [],
		admin: false,
		party: null
	});
	const rawActor: Actor =
		actorMode === 'member_owner'
			? memberActor(ownerId)
			: actorMode === 'member_other'
				? memberActor(otherId)
				: actorMode === 'sync'
					? {
							kind: 'system',
							run: testId<'sys_run'>('run-1'),
							by: { sync: 'orders.sync.kingdee', instance: ledger }
						}
					: {
							kind: 'system',
							run: testId<'sys_run'>('run-2'),
							by: { automation: 'give_reserved' }
						};

	const actor = classifyOrderLineActor(rawActor);
	if (actorMode === 'sync' && (!actor.isSystem || !actor.isSync || actor.checkReserve))
		return false;
	if (
		actorMode === 'give_reserved' &&
		(!actor.isSystem || !actor.isGiveAutomation || !actor.checkReserve)
	)
		return false;
	if (
		(actorMode === 'member_owner' || actorMode === 'member_other') &&
		(actor.isSystem || actor.isSync || !actor.checkReserve)
	)
		return false;

	const createPre = validateCreateOrderLinePreflight(
		[{ set: { shipped_quantity: writeScenario === 'sealed' ? '1.000' : null, line_closed: null } }],
		actor.isSystem
	);
	if (!actor.isSystem && writeScenario === 'sealed' && createPre?.key !== 'errors.evidence_sealed')
		return false;
	if (actor.isSystem && createPre !== null) return false;

	const updatePre = validateUpdateOrderLinePreflight(
		[
			{
				before: { product: prod1, shipped_quantity: '0.000', line_closed: false },
				set: {
					product: writeScenario === 'product_change' ? prod2 : prod1,
					shipped_quantity: writeScenario === 'sealed' ? '2.000' : '0.000',
					line_closed: false
				}
			}
		],
		actor.isSystem
	);
	if (!actor.isSystem && writeScenario === 'product_change') {
		if (updatePre?.key !== 'errors.line_basis_locked') return false;
	} else if (!actor.isSystem && writeScenario === 'sealed') {
		if (updatePre?.key !== 'errors.evidence_sealed') return false;
	} else if (updatePre !== null) {
		return false;
	}

	const order = {
		id: orderId,
		direction: directionMode,
		ledger,
		owner: ownerId,
		ordered_on: day,
		warehouse: whId,
		estimated_delivery_date: due,
		kingdee: null
	};
	const orderById = new Map([[orderId, order]]);
	const groupById = new Map([
		[grp1, { id: grp1, estimated_delivery_date: due }],
		[grp2, { id: grp2, estimated_delivery_date: PlainDate.make('2026-04-25') }]
	]);
	const groupByOrderSeq = new Map([[`${orderId}:1`, { id: grp1, estimated_delivery_date: due }]]);

	const createPricing = buildCreatePricingInputs(
		[
			{
				after: {
					order: orderId,
					group: null,
					batch_sequence: writeScenario === 'batch_seq' ? 1 : null,
					product: prod1,
					quantity: '10.000',
					unit_price: '100.0000',
					discount_pct: '0',
					tax_rate: '13',
					source_entry_id: 'E-1',
					net: '884.96',
					tax: '115.04',
					total: '1000.00'
				}
			}
		],
		actor.isSystem
	);
	if (actor.isSystem && createPricing[0]?.held?.total !== '1000.00') return false;
	if (!actor.isSystem && createPricing[0]?.held !== undefined) return false;

	const beforeLine = {
		id: lineId,
		order: orderId,
		product: prod1,
		product_code: 'SKU-1',
		product_name: 'Resin',
		product_spec: null,
		unit: 'kg',
		quantity: '10.000',
		unit_price: '100.0000',
		discount_pct: '0',
		tax_rate: '13',
		packaging: null,
		estimated_payment_date: null,
		purchase_order: null,
		purchase_order_line: null,
		purchase_order_no: null,
		shipped_quantity: '0.000',
		source_entry_id: null,
		group: grp2,
		reserved: '5.000'
	};

	const updatePricing = buildUpdatePricingInputs(
		[
			{
				before: beforeLine,
				set: {
					batch_sequence: writeScenario === 'batch_seq' ? 1 : undefined,
					group: undefined,
					quantity: '10.000'
				}
			}
		],
		actor.isSystem
	);
	if (writeScenario === 'batch_seq' && updatePricing[0]?.group !== null) return false;
	if (writeScenario !== 'batch_seq' && updatePricing[0]?.group !== grp2) return false;

	const createLinkEntries = buildCreatePurchaseLinkEntries(
		[
			{
				set: { purchase_order_no: 'PO-1' },
				after: { order: orderId, product: prod1, purchase_order: poId, purchase_order_line: null }
			}
		],
		orderById,
		actor.isSystem
	);
	if (createLinkEntries.length !== (actor.isSystem ? 0 : 1)) return false;

	const updateLinkEntries = buildUpdatePurchaseLinkEntries(
		[
			{
				before: beforeLine,
				set: { purchase_order: writeScenario === 'normal' ? poId : undefined },
				after: {
					purchase_order: writeScenario === 'normal' ? poId : null,
					purchase_order_line: null
				}
			}
		],
		orderById,
		actor.isSystem
	);
	const expectUpdateLinks = !actor.isSystem && writeScenario === 'normal' ? 1 : 0;
	if (updateLinkEntries.length !== expectUpdateLinks) return false;

	const derivedRow = {
		source_entry_id: null,
		quantity: '10.000',
		unit_price: '100.0000',
		discount_pct: '0',
		tax_rate: '13',
		product_code: 'SKU-1',
		product_name: 'Resin',
		product_spec: null,
		unit: 'kg',
		currency: 'CNY' as const,
		net: '884.96',
		tax: '115.04',
		total: '1000.00',
		floor_net: null,
		floor_on: null
	};

	const createSet: CreateOrderLineSetBase = {
		estimated_payment_date: writeScenario === 'est_pay_date' ? due : null,
		batch_sequence: writeScenario === 'batch_seq' ? 1 : undefined,
		line_key: null
	};
	const createPlan = evaluateCreateOrderLines({
		changes: [
			{
				set: createSet,
				after: {
					id: lineId,
					order: orderId,
					group: null,
					batch_sequence: writeScenario === 'batch_seq' ? 1 : null,
					product: prod1,
					shipped_quantity: null,
					line_closed: null,
					reserved: directionMode === 'sales' ? '3.000' : '0.000'
				},
				lineKey: 'lk-1'
			}
		],
		computed: [derivedRow],
		actor,
		orderById,
		groupById,
		groupByOrderSeq,
		syncedPoNos: new Map([[0, 'PO-1']])
	});

	if (!actor.isSystem && writeScenario === 'est_pay_date' && directionMode === 'sales') {
		if (createPlan.ok || createPlan.key !== 'errors.estimated_payment_purchasing_only')
			return false;
	} else {
		if (!createPlan.ok) return false;
		if (writeScenario === 'batch_seq' && createPlan.sets[0]?.group !== grp1) return false;
		if (
			writeScenario === 'batch_seq' &&
			!actor.isSync &&
			createPlan.sets[0]?.batch_sequence !== null
		)
			return false;
		if (createPlan.sets[0]?.line_key !== 'lk-1') return false;
		const expectSalesChecks = directionMode === 'sales' && !actor.isSystem ? 1 : 0;
		if (createPlan.reserving.length !== expectSalesChecks) return false;
		if (createPlan.selling.length !== expectSalesChecks) return false;
	}

	// Update evaluation: dropping reserved from 5 -> 2 must be allowed for owner & `give_reserved`, refused for other member
	const updateSet: UpdateOrderLineSetBase = {
		estimated_payment_date: writeScenario === 'est_pay_date' ? due : null,
		batch_sequence: writeScenario === 'batch_seq' ? 1 : undefined,
		reserved: directionMode === 'sales' ? '2.000' : undefined
	};
	const updatePlan = evaluateUpdateOrderLines({
		changes: [
			{
				before: beforeLine,
				set: updateSet,
				after: {
					group: grp2,
					shipped_quantity: '0.000',
					line_closed: false,
					reserved: directionMode === 'sales' ? '2.000' : '0.000'
				}
			}
		],
		computed: [derivedRow],
		actor,
		orderById,
		groupById,
		groupByOrderSeq,
		syncedPoNos: new Map()
	});

	if (!actor.isSystem && writeScenario === 'est_pay_date' && directionMode === 'sales') {
		if (updatePlan.ok || updatePlan.key !== 'errors.estimated_payment_purchasing_only')
			return false;
	} else if (actorMode === 'member_other' && directionMode === 'sales') {
		if (updatePlan.ok || updatePlan.key !== 'errors.reserve_owner_only') return false;
	} else {
		if (!updatePlan.ok) return false;
		if (writeScenario === 'batch_seq') {
			if (updatePlan.sets[0]?.group !== grp1 || updatePlan.sets[0]?.batch_sequence !== null)
				return false;
		}
		if (directionMode === 'sales') {
			const expectReserveRows = actor.checkReserve ? 1 : 0;
			const expectSellingRows = actor.isSystem ? 0 : 1;
			if (updatePlan.reserving.length !== expectReserveRows) return false;
			if (updatePlan.selling.length !== expectSellingRows) return false;
		}
	}

	return true;
}
