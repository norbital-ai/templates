// Direct-import formal verification of Trade Operations `src/service/order_update/+service.ts`.
// Proves metadata-only archive reservation release, region move repricing/unreserving,
// confirmation guards (lines, floor, Kingdee bindings), and selling-limit delta collection.
import { PlainDate, type Id } from '@norbital-ai/fuselage/pure';
import type { InstanceId } from '@norbital-ai/fuselage';
import {
	admitPartyCheck,
	collectOrderSellingDeltas,
	collectOrderUpdateLookups,
	contactOf,
	evaluateOrderUpdates,
	kingdeeActionOnly,
	metadataOnly,
	type OrderUpdateChange,
	type OrderUpdateLineRow,
	type OrderUpdateRow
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

type UpdateScenario =
	'archive' | 'move_region' | 'confirm_ok' | 'confirm_below_floor' | 'move_owner';

let scenario: UpdateScenario = 'archive';
let hasLines = true;

export function setOrderUpdateCase(s: UpdateScenario, lines: boolean) {
	scenario = s;
	hasLines = lines;
}

/** Order update validation, region-move unreserving, archive release, and confirmation gating stay sound. */
export function orderUpdateRulesSound() {
	if (
		!metadataOnly({ archived: true }) ||
		!metadataOnly({
			payment_time: PlainDate.unsafe('2026-12-30'),
			logistics_carrier: testId<'logistics_carriers'>('car-1'),
			customer_po_files: [],
			logistics_fee: '350.00',
			other_freight: '120.00',
			acceptance_discount_fee: '80.00',
			estimated_fx_rate: '7.250000'
		}) ||
		metadataOnly({ archived: true, currency: 'USD' }) ||
		metadataOnly({ logistics_fee: '350.00', payment_terms: null }) ||
		!kingdeeActionOnly({ kingdee_action: 'close' }) ||
		kingdeeActionOnly({ kingdee_action: 'close', currency: 'USD' })
	)
		return false;

	const ledger = testLedger('k1');
	const ordId = testId<'orders'>('ord-1');
	const lineId = testId<'order_lines'>('line-1');
	const grpId = testId<'order_groups'>('grp-1');
	const partyId = testId<'parties'>('party-1');
	const contactId = testId<'contacts'>('ct-1');
	const whSouth = testId<'warehouses'>('wh-south');
	const whEast = testId<'warehouses'>('wh-east');
	const prodId = testId<'products'>('prod-1');
	const settleId = testId<'settlements'>('set-1');
	const owner1 = testId<'sys_user'>('u-1');
	const owner2 = testId<'sys_user'>('u-2');
	const day = PlainDate.make('2026-04-10');

	if (contactOf([{ id: contactId, party: partyId, primary: true }], partyId) !== contactId)
		return false;

	const party = {
		id: partyId,
		active: true,
		kind: 'customer' as const,
		source: ledger,
		name: 'Acme Buyer',
		address: '10 Harbor Rd'
	};
	const wh1 = {
		id: whSouth,
		active: true,
		source: ledger,
		group_code: 'SOUTH',
		name: 'South WH',
		address: 'South Park',
		address_override: null
	};
	const wh2 = {
		id: whEast,
		active: true,
		source: ledger,
		group_code: 'EAST',
		name: 'East WH',
		address: 'East Park',
		address_override: null
	};
	if (!admitPartyCheck(party, 'sales', wh1).ok) return false;
	if (admitPartyCheck(party, 'purchasing', wh1).ok) return false;

	const baseOrder: OrderUpdateRow = {
		id: ordId,
		linked: scenario === 'move_owner',
		archived: false,
		direction: 'sales',
		party: partyId,
		owner: owner1,
		warehouse: whSouth,
		ordered_on: day,
		estimated_delivery_date: day,
		currency: 'CNY',
		tax_inclusive: true,
		payment_method: null,
		order_source: null,
		payment_terms: settleId,
		payment_time: null,
		trade: { kind: 'domestic' },
		contact: contactId,
		party_order_no: null,
		delivery_address: '10 Harbor Rd',
		logistics_handler: null,
		contract_remarks: null,
		source_order_key: null,
		ledger,
		kingdee:
			scenario === 'move_owner'
				? {
						status: 'issued',
						closed: false,
						owner_verified: true,
						exchange_rate: '1',
						fid: 'f1',
						reference: 'SO-1',
						version: '1'
					}
				: null,
		write_target: null
	};

	const change: OrderUpdateChange =
		scenario === 'archive'
			? { before: baseOrder, set: { archived: true }, after: { ...baseOrder, archived: true } }
			: scenario === 'move_region'
				? {
						before: baseOrder,
						set: { warehouse: whEast },
						after: { ...baseOrder, warehouse: whEast }
					}
				: scenario === 'move_owner'
					? {
							before: baseOrder,
							set: { owner: owner2 },
							after: { ...baseOrder, owner: owner2 }
						}
					: {
							before: baseOrder,
							set: { linked: true },
							after: { ...baseOrder, linked: true }
						};

	const lookups = collectOrderUpdateLookups([change]);
	if (!lookups.ids.includes(ordId)) return false;

	const line: OrderUpdateLineRow = {
		id: lineId,
		revision: 1,
		order: ordId,
		group: grpId,
		product: prodId,
		unit: 'kg',
		quantity: '10.000',
		unit_price: scenario === 'confirm_below_floor' ? '50.0000' : '113.0000',
		discount_pct: '0',
		tax_rate: '13',
		reserved: '5.000'
	};
	const byOrder = new Map([[ordId, hasLines ? [line] : []]]);

	const deltas = collectOrderSellingDeltas([change], byOrder);
	if (scenario === 'move_owner' && hasLines && deltas.length !== 1) return false;

	const evaluated = evaluateOrderUpdates({
		changes: [change],
		isSystemActor: false,
		handlers: [],
		teams: [],
		parties: [party],
		byOrder,
		groupsOf: new Map([[ordId, [{ id: grpId, revision: 1, order: ordId }]]]),
		config: { floor_rule: 'refuse' },
		byWarehouse: new Map([
			[whSouth, wh1],
			[whEast, wh2]
		]),
		contacts: [{ id: contactId, party: partyId, primary: true }],
		profileOf: new Map([
			[
				owner1,
				{
					user_id: owner1,
					kingdee_employee_id: 'emp-1',
					kingdee_department_id: 'dept-1',
					kingdee_biller_id: null
				}
			]
		]),
		termsById: new Map([[settleId, 'NET30']]),
		selectableSettlements: new Set([settleId]),
		settlementNameById: new Map([[settleId, 'Net 30']]),
		movedOwnerNameById: new Map([[owner2, 'Bob']]),
		activeProducts: new Set([prodId]),
		floors: [
			{
				product: prodId,
				currency: 'CNY',
				group_code: 'SOUTH',
				effective_on: day,
				unit: 'kg',
				floor_net: '90.00000000'
			}
		],
		resolveMapping: () => ({ kind: 'ready', target: { account: 'a/b', branch: '0' } }),
		newSourceKey: () => 'src-key-1'
	});

	if (scenario === 'archive') {
		return evaluated.ok && evaluated.holding.length === (hasLines ? 1 : 0);
	}
	if (scenario === 'move_region') {
		if (!evaluated.ok) return false;
		const upd = evaluated.transformed[0]?.lines?.update?.[0];
		return !hasLines || upd?.set.reserved === '0.000';
	}
	if (scenario === 'move_owner') {
		if (!evaluated.ok) return false;
		const patched = evaluated.transformed[0];
		return (
			patched?.owner_name === 'Bob' &&
			patched.kingdee?.owner_verified === false &&
			evaluated.selling.length === (hasLines ? 1 : 0)
		);
	}
	if (!hasLines) return !evaluated.ok && evaluated.key === 'errors.lines_required';
	if (scenario === 'confirm_below_floor') {
		return !evaluated.ok && evaluated.key === 'errors.floor_below';
	}
	if (!evaluated.ok || evaluated.transformed[0]?.source_order_key !== 'src-key-1') return false;
	// Guarded sync-routed Kingdee void/close: refused when unlinked, accepted when audited & linked.
	const linkedAudited: OrderUpdateRow = {
		...baseOrder,
		linked: true,
		source_order_key: 'src-key-1',
		write_target: { account: 'a/b', branch: '0' },
		kingdee: {
			status: 'issued',
			closed: false,
			owner_verified: true,
			exchange_rate: '1',
			fid: 'f1',
			reference: 'SO-1',
			version: '1'
		}
	};
	const closeUnlinked = evaluateOrderUpdates({
		changes: [{ before: baseOrder, set: { kingdee_action: 'close' }, after: baseOrder }],
		isSystemActor: false,
		handlers: [],
		teams: [],
		parties: [party],
		byOrder,
		groupsOf: new Map(),
		config: { floor_rule: 'refuse' },
		byWarehouse: new Map([[whSouth, wh1]]),
		contacts: [],
		profileOf: new Map(),
		termsById: new Map(),
		selectableSettlements: new Set(),
		settlementNameById: new Map(),
		movedOwnerNameById: new Map(),
		activeProducts: new Set(),
		floors: [],
		resolveMapping: () => ({ kind: 'none' }),
		newSourceKey: () => 'src-key-1'
	});
	const closeAudited = evaluateOrderUpdates({
		changes: [{ before: linkedAudited, set: { kingdee_action: 'close' }, after: linkedAudited }],
		isSystemActor: false,
		handlers: [],
		teams: [],
		parties: [party],
		byOrder,
		groupsOf: new Map(),
		config: { floor_rule: 'refuse' },
		byWarehouse: new Map([[whSouth, wh1]]),
		contacts: [],
		profileOf: new Map(),
		termsById: new Map(),
		selectableSettlements: new Set(),
		settlementNameById: new Map(),
		movedOwnerNameById: new Map(),
		activeProducts: new Set(),
		floors: [],
		resolveMapping: () => ({ kind: 'none' }),
		newSourceKey: () => 'src-key-1'
	});
	const voidAudited = evaluateOrderUpdates({
		changes: [{ before: linkedAudited, set: { kingdee_action: 'void' }, after: linkedAudited }],
		isSystemActor: false,
		handlers: [],
		teams: [],
		parties: [party],
		byOrder,
		groupsOf: new Map(),
		config: { floor_rule: 'refuse' },
		byWarehouse: new Map([[whSouth, wh1]]),
		contacts: [],
		profileOf: new Map(),
		termsById: new Map(),
		selectableSettlements: new Set(),
		settlementNameById: new Map(),
		movedOwnerNameById: new Map(),
		activeProducts: new Set(),
		floors: [],
		resolveMapping: () => ({ kind: 'none' }),
		newSourceKey: () => 'src-key-1'
	});
	if (
		!closeUnlinked.ok &&
		closeUnlinked.key === 'errors.kingdee_status_order_unlinked' &&
		closeAudited.ok &&
		closeAudited.transformed[0]?.kingdee_action === 'close' &&
		!voidAudited.ok &&
		voidAudited.key === 'errors.kingdee_status_action_invalid'
	) {
		// Clearing warehouse on update is refused, while metadata edits on a Kingdee order without warehouse stay allowed.
		const clearWh = evaluateOrderUpdates({
			changes: [
				{ before: baseOrder, set: { warehouse: null }, after: { ...baseOrder, warehouse: null } }
			],
			isSystemActor: false,
			handlers: [],
			teams: [],
			parties: [party],
			byOrder,
			groupsOf: new Map(),
			config: { floor_rule: 'refuse' },
			byWarehouse: new Map([[whSouth, wh1]]),
			contacts: [],
			profileOf: new Map(),
			termsById: new Map(),
			selectableSettlements: new Set(),
			settlementNameById: new Map(),
			movedOwnerNameById: new Map(),
			activeProducts: new Set(),
			floors: [],
			resolveMapping: () => ({ kind: 'none' }),
			newSourceKey: () => 'src-key-1'
		});
		const kdNoWh: OrderUpdateRow = { ...linkedAudited, warehouse: null };
		const metaOnKdNoWh = evaluateOrderUpdates({
			changes: [
				{
					before: kdNoWh,
					set: { contract_remarks: 'note' },
					after: { ...kdNoWh, contract_remarks: 'note' }
				}
			],
			isSystemActor: false,
			handlers: [],
			teams: [],
			parties: [party],
			byOrder,
			groupsOf: new Map(),
			config: { floor_rule: 'refuse' },
			byWarehouse: new Map(),
			contacts: [],
			profileOf: new Map(),
			termsById: new Map(),
			selectableSettlements: new Set(),
			settlementNameById: new Map(),
			movedOwnerNameById: new Map(),
			activeProducts: new Set(),
			floors: [],
			resolveMapping: () => ({ kind: 'none' }),
			newSourceKey: () => 'src-key-1'
		});
		// Switching to an archived settlement is refused, while keeping an existing archived settlement during another edit is allowed.
		const archivedSettleId = testId<'settlements'>('set-archived');
		const switchToArchived = evaluateOrderUpdates({
			changes: [
				{
					before: baseOrder,
					set: { payment_terms: archivedSettleId },
					after: { ...baseOrder, payment_terms: archivedSettleId }
				}
			],
			isSystemActor: false,
			handlers: [],
			teams: [],
			parties: [party],
			byOrder,
			groupsOf: new Map(),
			config: { floor_rule: 'refuse' },
			byWarehouse: new Map([[whSouth, wh1]]),
			contacts: [],
			profileOf: new Map(),
			termsById: new Map([
				[settleId, 'NET30'],
				[archivedSettleId, 'OLD']
			]),
			selectableSettlements: new Set([settleId]),
			settlementNameById: new Map([
				[settleId, 'Net 30'],
				[archivedSettleId, 'Old Term']
			]),
			movedOwnerNameById: new Map(),
			activeProducts: new Set(),
			floors: [],
			resolveMapping: () => ({ kind: 'none' }),
			newSourceKey: () => 'src-key-1'
		});
		const historicalArchivedOrder: OrderUpdateRow = {
			...baseOrder,
			payment_terms: archivedSettleId
		};
		const keepArchivedOnEdit = evaluateOrderUpdates({
			changes: [
				{
					before: historicalArchivedOrder,
					set: { contract_remarks: 'still valid' },
					after: { ...historicalArchivedOrder, contract_remarks: 'still valid' }
				}
			],
			isSystemActor: false,
			handlers: [],
			teams: [],
			parties: [party],
			byOrder,
			groupsOf: new Map(),
			config: { floor_rule: 'refuse' },
			byWarehouse: new Map([[whSouth, wh1]]),
			contacts: [],
			profileOf: new Map(),
			termsById: new Map([[archivedSettleId, 'OLD']]),
			selectableSettlements: new Set([settleId]),
			settlementNameById: new Map([[archivedSettleId, 'Old Term']]),
			movedOwnerNameById: new Map(),
			activeProducts: new Set(),
			floors: [],
			resolveMapping: () => ({ kind: 'none' }),
			newSourceKey: () => 'src-key-1'
		});
		return (
			!clearWh.ok &&
			clearWh.key === 'errors.warehouse_required' &&
			metaOnKdNoWh.ok &&
			!switchToArchived.ok &&
			switchToArchived.key === 'errors.payment_terms_archived' &&
			keepArchivedOnEdit.ok
		);
	}
	return false;
}
