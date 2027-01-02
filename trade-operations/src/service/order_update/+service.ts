// Pure zero-runtime-dep order update validation, confirmation, repricing/rebatching, and selling-delta service.
import type { Actor, Id, PlainDate, Row, StoredRow, UpdateInput } from '@norbital-ai/fuselage';
import { floorFor, floorNetInUnit, quoteBelowFloor, type Floor } from '../commercial/+service.js';
import { brandHandlers, logisticsStaff } from '../order_review/+service.js';
import { kingdeeEnded, orderAllows } from '../order_state/+service.js';
import {
	defaultDeliveryAddress,
	isSelfPickupTerms,
	warehousePlace
} from '../order_trade/+service.js';
import { regionKeyOf } from '../quantities/+service.js';

export const ORDER_TERMS = [
	'direction',
	'party',
	'owner',
	'warehouse',
	'ordered_on',
	'estimated_delivery_date',
	'currency',
	'tax_inclusive',
	'payment_method',
	'order_source',
	'payment_terms',
	'payment_time',
	'trade',
	'contact',
	'party_order_no',
	'delivery_address',
	'logistics_handler',
	'contract_remarks'
] as const;

export const KINGDEE_HEADER_FIELDS = [
	'party',
	'currency',
	'ordered_on',
	'owner',
	'payment_terms'
] as const;

export const PRICING_BASIS_FIELDS = [
	'party',
	'warehouse',
	'currency',
	'tax_inclusive',
	'ordered_on'
] as const;

const LOCAL_METADATA_KEYS: ReadonlySet<string> = new Set([
	'contract_remarks',
	'internal_memo',
	'customer_po_files',
	'logistics_carrier',
	'payment_time',
	'archived',
	'logistics_fee',
	'other_freight',
	'acceptance_discount_fee',
	'estimated_fx_rate'
]);

/** A workspace-local metadata/charge or archive change: it touches no commercial term, line or Kingdee status. */
export const metadataOnly = (set: object): boolean =>
	Object.keys(set).every((key) => LOCAL_METADATA_KEYS.has(key));

/** A pure Kingdee lifecycle transition request (`void` / `close` or clearing it) pushed via `orders/+kingdee.sync.ts`. */
export const kingdeeActionOnly = (set: object): boolean => {
	const keys = Object.keys(set);
	return keys.length === 1 && keys[0] === 'kingdee_action';
};

export type OrderContact = Pick<StoredRow<'contacts'>, 'id' | 'party' | 'primary'>;

/** The contact an order names: one of its party's, by default the party's Kingdee contact. */
export const contactOf = (
	contacts: readonly OrderContact[],
	party: Id<'parties'>
): Id<'contacts'> | null => contacts.find((c) => c.party === party && c.primary)?.id ?? null;

export type PartyAdmissionRefusal = {
	readonly ok: false;
	readonly key: 'errors.party_inactive' | 'errors.party_direction' | 'errors.ledger_mismatch';
	readonly field: 'party' | 'warehouse';
};

export function admitPartyCheck<
	P extends Pick<StoredRow<'parties'>, 'active' | 'kind' | 'source' | 'name' | 'address'>
>(
	party: P | undefined,
	direction: Row<'orders'>['direction'],
	warehouse: Pick<StoredRow<'warehouses'>, 'source'> | undefined
): { readonly ok: true; readonly party: P } | PartyAdmissionRefusal {
	if (!party || !party.active) return { ok: false, key: 'errors.party_inactive', field: 'party' };
	if (party.kind !== 'both' && party.kind !== (direction === 'sales' ? 'customer' : 'supplier'))
		return { ok: false, key: 'errors.party_direction', field: 'party' };
	if (warehouse && warehouse.source !== party.source)
		return { ok: false, key: 'errors.ledger_mismatch', field: 'warehouse' };
	return { ok: true, party };
}

export type OrderUpdateRow = Pick<
	StoredRow<'orders'>,
	| 'id'
	| 'linked'
	| 'archived'
	| 'direction'
	| 'party'
	| 'owner'
	| 'warehouse'
	| 'ordered_on'
	| 'estimated_delivery_date'
	| 'currency'
	| 'tax_inclusive'
	| 'payment_method'
	| 'order_source'
	| 'payment_terms'
	| 'payment_time'
	| 'trade'
	| 'contact'
	| 'party_order_no'
	| 'delivery_address'
	| 'logistics_handler'
	| 'contract_remarks'
	| 'source_order_key'
	| 'ledger'
	| 'kingdee'
	| 'write_target'
>;

export type OrderUpdateChange<TSet extends UpdateInput<'orders'> = UpdateInput<'orders'>> = {
	readonly before: OrderUpdateRow;
	readonly set: TSet;
	readonly after: OrderUpdateRow;
};

export function collectOrderUpdateLookups(changes: readonly OrderUpdateChange[]): {
	readonly ids: readonly Id<'orders'>[];
	readonly movedOwnerIds: readonly Id<'sys_user'>[];
	readonly partyIds: readonly Id<'parties'>[];
	readonly contactIds: readonly Id<'contacts'>[];
	readonly warehouseIds: readonly Id<'warehouses'>[];
	readonly confirming: readonly OrderUpdateRow[];
	readonly amending: readonly OrderUpdateRow[];
	readonly settlementIds: readonly Id<'settlements'>[];
	readonly ledgerIds: readonly StoredRow<'orders'>['ledger'][];
	readonly namedIds: readonly Id<'sys_user'>[];
	readonly handlerIds: readonly Id<'sys_user'>[];
} {
	const priced = changes.filter(({ set }) => !metadataOnly(set) && !kingdeeActionOnly(set));
	const ids = [
		...new Set([
			...priced.map((c) => c.before.id),
			...changes.filter(({ set }) => set.archived !== undefined).map((c) => c.before.id)
		])
	];
	const movedOwnerIds = [
		...new Set(
			priced.flatMap(({ before, after }) => (after.owner !== before.owner ? [after.owner] : []))
		)
	];
	const partyIds = [
		...new Set(
			priced.flatMap(({ before, after }) => [
				...(before.party ? [before.party] : []),
				...(after.party ? [after.party] : [])
			])
		)
	];
	const contactIds = priced.flatMap(({ after }) => after.contact ?? []);
	const warehouseIds = [
		...new Set(
			priced.flatMap(({ before, after }) => [before, after].flatMap((o) => o.warehouse ?? []))
		)
	];
	const confirming = changes.flatMap(({ before, after }) =>
		!before.linked && after.linked ? [before] : []
	);
	const amending = changes.flatMap(({ before, set, after }) =>
		before.linked &&
		before.write_target &&
		((set.owner !== undefined && set.owner !== before.owner) ||
			(set.currency !== undefined && set.currency !== before.currency) ||
			(set.payment_terms !== undefined && set.payment_terms !== before.payment_terms))
			? [after]
			: []
	);
	const settlementIds = [
		...new Set(
			[
				...priced.flatMap(({ before, after }) => [before, after]),
				...confirming,
				...amending
			].flatMap((order) => order.payment_terms ?? [])
		)
	];
	const ledgerIds = [...new Set([...confirming, ...amending].map((order) => order.ledger))];
	const namedIds = [
		...new Set([
			...[...confirming, ...amending].map((order) => order.owner),
			...confirming.flatMap((order) => order.logistics_handler ?? []),
			...changes.flatMap(({ before, set }) =>
				before.linked && before.write_target ? (set.logistics_handler ?? []) : []
			)
		])
	];
	const handlerIds = changes.flatMap(({ set }) => set.logistics_handler ?? []);
	return {
		ids,
		movedOwnerIds,
		partyIds,
		contactIds,
		warehouseIds,
		confirming,
		amending,
		settlementIds,
		ledgerIds,
		namedIds,
		handlerIds
	};
}

export type OrderSetupRefusalKey =
	| 'errors.kingdee_setup_writeAccount'
	| 'errors.kingdee_setup_purchaseAccount'
	| 'errors.kingdee_setup_billerId'
	| 'errors.kingdee_setup_approverId'
	| 'errors.kingdee_setup_baseCurrency'
	| 'errors.kingdee_setup_branchNo'
	| 'errors.kingdee_setup_currencyBindings'
	| 'errors.kingdee_setup_orderCurrency'
	| 'errors.kingdee_setup_settlementRules';

export type OrderUpdateRefusalKey =
	| PartyAdmissionRefusal['key']
	| OrderSetupRefusalKey
	| 'errors.evidence_sealed'
	| 'errors.line_basis_locked'
	| 'errors.warehouse_required'
	| 'errors.payment_terms_required'
	| 'errors.payment_terms_archived'
	| 'errors.logistics_handler'
	| 'errors.order_archived'
	| 'errors.kingdee_ended'
	| 'errors.kingdee_status_order_unlinked'
	| 'errors.kingdee_status_action_invalid'
	| 'errors.kingdee_owner_unbound'
	| 'errors.kingdee_logistics_unbound'
	| 'errors.contact_party'
	| 'errors.group_has_lines'
	| 'errors.save_before_confirm'
	| 'errors.configuration_missing'
	| 'errors.lines_required'
	| 'errors.lines_pending'
	| 'errors.warehouse_inactive'
	| 'errors.payment_terms'
	| 'errors.product_inactive'
	| 'errors.floor_below';

export type OrderUpdateRefusal = {
	readonly ok: false;
	readonly key: OrderUpdateRefusalKey;
	readonly row?: number;
	readonly field?:
		| 'direction'
		| 'party'
		| 'warehouse'
		| 'payment_terms'
		| 'logistics_handler'
		| 'owner'
		| 'currency'
		| 'ordered_on'
		| 'party_order_no'
		| 'estimated_delivery_date'
		| 'contact'
		| 'kingdee_action';
};

export type OrderMappingResolution =
	| { readonly kind: 'none' }
	| { readonly kind: 'incomplete'; readonly key: OrderSetupRefusalKey }
	| { readonly kind: 'ready'; readonly target: StoredRow<'orders'>['write_target'] };

export type OrderUpdateLineRow = Pick<
	Row<'order_lines'>,
	| 'id'
	| 'revision'
	| 'order'
	| 'group'
	| 'product'
	| 'unit'
	| 'quantity'
	| 'unit_price'
	| 'discount_pct'
	| 'tax_rate'
	| 'reserved'
	| '$approval'
>;

export type OrderUpdateGroupRow = Pick<StoredRow<'order_groups'>, 'id' | 'revision' | 'order'>;

export type OrderUpdatePartyRow = Pick<
	StoredRow<'parties'>,
	'id' | 'active' | 'kind' | 'source' | 'name' | 'address'
>;

export type OrderUpdateWarehouseRow = Pick<
	StoredRow<'warehouses'>,
	'id' | 'active' | 'source' | 'group_code' | 'name' | 'address' | 'address_override'
>;

export type OrderUpdateProfileRow = Pick<
	StoredRow<'user_profiles'>,
	'user_id' | 'kingdee_employee_id' | 'kingdee_department_id' | 'kingdee_biller_id'
>;

export type OrderSellingDelta = {
	readonly row: number;
	readonly line: Id<'order_lines'>;
	readonly owner: Id<'sys_user'>;
	readonly on: PlainDate;
	readonly quantity: string;
	readonly unit: string;
	readonly was: {
		readonly owner: Id<'sys_user'>;
		readonly on: PlainDate;
		readonly quantity: string;
		readonly unit: string;
	} | null;
};

export function collectOrderSellingDeltas(
	changes: readonly OrderUpdateChange[],
	byOrder: ReadonlyMap<
		Id<'orders'>,
		readonly Pick<OrderUpdateLineRow, 'id' | 'unit' | 'quantity'>[]
	>
): readonly OrderSellingDelta[] {
	return changes.flatMap(({ before, set, after }, row): OrderSellingDelta[] => {
		if (after.direction !== 'sales' || after.archived) return [];
		if (!before.archived && before.owner === after.owner && before.ordered_on === after.ordered_on)
			return [];
		const gone = new Set((set.lines?.delete ?? []).map((line) => line.id));
		const written = new Map(
			(set.lines?.update ?? []).map((line) => [line.target.id, line.set.quantity])
		);
		return (byOrder.get(before.id) ?? [])
			.filter((line) => !gone.has(line.id))
			.map(({ id, unit, quantity }) => ({
				row,
				line: id,
				owner: after.owner,
				on: after.ordered_on,
				quantity: written.get(id) ?? quantity,
				unit,
				was: before.archived ? null : { owner: before.owner, on: before.ordered_on, quantity, unit }
			}));
	});
}

export function evaluateOrderUpdates<
	TSet extends UpdateInput<'orders'>,
	TLine extends OrderUpdateLineRow
>(args: {
	readonly changes: readonly OrderUpdateChange<TSet>[];
	readonly isSystemActor: boolean;
	readonly handlers: readonly Pick<Row<'sys_user'>, 'id' | 'team' | 'active'>[];
	readonly teams: readonly Pick<Row<'sys_team'>, 'id'>[];
	readonly parties: readonly OrderUpdatePartyRow[];
	readonly byOrder: ReadonlyMap<Id<'orders'>, readonly TLine[]>;
	readonly groupsOf: ReadonlyMap<Id<'orders'>, readonly OrderUpdateGroupRow[]>;
	readonly config: { readonly floor_rule: string } | undefined;
	readonly byWarehouse: ReadonlyMap<Id<'warehouses'>, OrderUpdateWarehouseRow>;
	readonly contacts: readonly OrderContact[];
	readonly profileOf: ReadonlyMap<Id<'sys_user'>, OrderUpdateProfileRow>;
	readonly termsById: ReadonlyMap<Id<'settlements'>, string>;
	readonly selectableSettlements: ReadonlySet<Id<'settlements'>>;
	readonly settlementNameById: ReadonlyMap<Id<'settlements'>, string>;
	readonly movedOwnerNameById: ReadonlyMap<Id<'sys_user'>, string>;
	readonly activeProducts: ReadonlySet<Id<'products'>>;
	readonly floors: readonly Floor[];
	readonly resolveMapping: (input: {
		readonly ledger: StoredRow<'orders'>['ledger'];
		readonly direction: Row<'orders'>['direction'];
		readonly currency: Row<'orders'>['currency'];
		readonly termsCode: string;
		readonly audited: boolean;
	}) => OrderMappingResolution;
	readonly newSourceKey: () => string;
}):
	| {
			readonly ok: true;
			readonly transformed: readonly (UpdateInput<'orders'> & {
				readonly write_target?: StoredRow<'orders'>['write_target'];
			})[];
			readonly holding: readonly TLine[];
			readonly selling: readonly OrderSellingDelta[];
	  }
	| OrderUpdateRefusal {
	const transformed: (UpdateInput<'orders'> & {
		readonly write_target?: StoredRow<'orders'>['write_target'];
	})[] = [];
	const letGo: TLine[] = [];

	for (const [rowIndex, { before: old, set: input, after }] of args.changes.entries()) {
		if (
			input.kingdee !== undefined ||
			input.party_name !== undefined ||
			input.owner_name !== undefined
		)
			return { ok: false, key: 'errors.evidence_sealed' };
		if (
			input.source_order_key !== undefined &&
			input.source_order_key !== old.source_order_key &&
			(!args.isSystemActor || old.linked)
		)
			return { ok: false, key: 'errors.evidence_sealed' };
		if (old.linked && input.linked === false) return { ok: false, key: 'errors.evidence_sealed' };
		if (input.direction !== undefined && input.direction !== old.direction)
			return { ok: false, key: 'errors.line_basis_locked', field: 'direction' };
		if (input.warehouse === null)
			return { ok: false, key: 'errors.warehouse_required', field: 'warehouse' };
		if (input.payment_terms === null)
			return { ok: false, key: 'errors.payment_terms_required', field: 'payment_terms' };
		if (
			input.payment_terms !== undefined &&
			input.payment_terms !== old.payment_terms &&
			!args.selectableSettlements.has(input.payment_terms)
		)
			return { ok: false, key: 'errors.payment_terms_archived', field: 'payment_terms' };
		if (
			input.logistics_handler &&
			!logisticsStaff(args.handlers, args.teams, input.logistics_handler)
		)
			return { ok: false, key: 'errors.logistics_handler', field: 'logistics_handler' };

		const metadata = metadataOnly(input);
		if (old.archived && Object.keys(input).some((key) => key !== 'archived'))
			return { ok: false, key: 'errors.order_archived' };
		if (input.kingdee_action !== undefined) {
			if (!kingdeeActionOnly(input))
				return {
					ok: false,
					key: 'errors.kingdee_status_action_invalid',
					field: 'kingdee_action'
				};
			if (input.kingdee_action === null) {
				transformed.push({ kingdee_action: null });
				continue;
			}
			if (!old.linked || !old.kingdee || !old.write_target || !old.source_order_key)
				return {
					ok: false,
					key: 'errors.kingdee_status_order_unlinked',
					field: 'kingdee_action'
				};
			if (!orderAllows(old, input.kingdee_action))
				return {
					ok: false,
					key: 'errors.kingdee_status_action_invalid',
					field: 'kingdee_action'
				};
			transformed.push({ kingdee_action: input.kingdee_action });
			continue;
		}
		if (input.archived === true && !metadata) return { ok: false, key: 'errors.order_archived' };
		if (metadata) {
			if (input.archived === true) letGo.push(...(args.byOrder.get(old.id) ?? []));
			transformed.push(input);
			continue;
		}

		const changedHeader = KINGDEE_HEADER_FIELDS.find(
			(k) => old.linked && input[k] !== undefined && input[k] !== old[k]
		);
		if (changedHeader && kingdeeEnded(old))
			return { ok: false, key: 'errors.kingdee_ended', field: changedHeader };

		if (old.linked && old.write_target) {
			if (input.owner !== undefined && input.owner !== old.owner) {
				const profile = args.profileOf.get(after.owner);
				if (!(profile?.kingdee_employee_id && profile.kingdee_department_id))
					return { ok: false, key: 'errors.kingdee_owner_unbound', field: 'owner' };
			}
			if (
				input.logistics_handler &&
				input.logistics_handler !== old.logistics_handler &&
				!kingdeeEnded(old) &&
				!args.profileOf.get(input.logistics_handler)?.kingdee_biller_id
			)
				return {
					ok: false,
					key: 'errors.kingdee_logistics_unbound',
					field: 'logistics_handler'
				};
			if (
				(input.currency !== undefined && input.currency !== old.currency) ||
				(input.payment_terms !== undefined && input.payment_terms !== old.payment_terms)
			) {
				const mapping = args.resolveMapping({
					ledger: old.ledger,
					direction: old.direction,
					currency: after.currency,
					termsCode: after.payment_terms ? (args.termsById.get(after.payment_terms) ?? '') : '',
					audited: old.kingdee?.status === 'issued'
				});
				if (mapping.kind === 'incomplete') return { ok: false, key: mapping.key };
			}
		}

		if (after.party_order_no !== old.party_order_no && kingdeeEnded(old))
			return { ok: false, key: 'errors.kingdee_ended', field: 'party_order_no' };

		const due = after.estimated_delivery_date;
		const movedDue = due !== old.estimated_delivery_date;
		if (old.linked && movedDue && kingdeeEnded(old))
			return { ok: false, key: 'errors.kingdee_ended', field: 'estimated_delivery_date' };

		const party = args.parties.find((p) => p.id === after.party);
		const warehouse = after.warehouse ? args.byWarehouse.get(after.warehouse) : undefined;
		const admittedResult = admitPartyCheck(party, old.direction, warehouse);
		if (!admittedResult.ok) return admittedResult;
		const admitted = admittedResult.party;

		if (old.linked && admitted.source !== old.ledger)
			return { ok: false, key: 'errors.ledger_mismatch', field: 'party' };
		if (
			after.contact &&
			!args.contacts.some((c) => c.id === after.contact && c.party === after.party)
		)
			return { ok: false, key: 'errors.contact_party', field: 'contact' };

		const own = args.byOrder.get(old.id) ?? [];
		const leaving = new Set([
			...(input.lines?.delete ?? []).map((line) => line.id),
			...(input.lines?.update ?? []).flatMap(({ target, set }) =>
				set.group !== undefined || set.batch_sequence != null ? [target.id] : []
			)
		]);
		const dropped = new Set((input.groups?.delete ?? []).map((group) => group.id));
		if (own.some((line) => line.group && dropped.has(line.group) && !leaving.has(line.id)))
			return { ok: false, key: 'errors.group_has_lines', row: rowIndex };

		const movedWarehouse = after.warehouse !== old.warehouse;
		const regionOf = (id: typeof old.warehouse) =>
			regionKeyOf(id ? args.byWarehouse.get(id) : null);
		const movedRegion = movedWarehouse && regionOf(after.warehouse) !== regionOf(old.warehouse);
		const movedParty = after.party !== old.party;
		const movedTerms = after.payment_terms !== old.payment_terms;

		const beforeDeliveryDefault = defaultDeliveryAddress(old.direction, {
			warehouse: warehousePlace(old.warehouse ? args.byWarehouse.get(old.warehouse) : undefined),
			partyAddress: args.parties.find((p) => p.id === old.party)?.address,
			selfPickup: isSelfPickupTerms(
				old.payment_terms ? args.settlementNameById.get(old.payment_terms) : null
			)
		});
		const afterDeliveryDefault = defaultDeliveryAddress(old.direction, {
			warehouse: warehousePlace(warehouse),
			partyAddress: admitted.address,
			selfPickup: isSelfPickupTerms(
				after.payment_terms ? args.settlementNameById.get(after.payment_terms) : null
			)
		});
		const defaults = {
			...(input.delivery_address === undefined &&
			(movedParty || movedWarehouse || movedTerms) &&
			(!old.delivery_address || old.delivery_address === beforeDeliveryDefault)
				? { delivery_address: afterDeliveryDefault }
				: {}),
			...(movedParty && input.contact === undefined
				? { contact: contactOf(args.contacts, after.party) }
				: {})
		};

		const repriced =
			own.length && PRICING_BASIS_FIELDS.some((k) => input[k] !== undefined && input[k] !== old[k])
				? {
						lines: {
							...input.lines,
							update: [
								...(input.lines?.update ?? []).map((update) =>
									movedRegion &&
									update.set.reserved === undefined &&
									own.some((l) => l.id === update.target.id && Number(l.reserved) > 0)
										? { ...update, set: { ...update.set, reserved: '0.000' } }
										: update
								),
								...own
									.filter((l) => !input.lines?.update?.some((u) => u.target.id === l.id))
									.map((l) => ({
										target: { id: l.id, revision: l.revision },
										set: {
											quantity: l.quantity,
											...(movedRegion && Number(l.reserved) > 0 ? { reserved: '0.000' } : {})
										}
									}))
							]
						}
					}
				: {};

		const batches = args.groupsOf.get(old.id) ?? [];
		const [only] = batches;
		const rebatched =
			only && batches.length === 1 && due && movedDue && !input.groups
				? {
						groups: {
							update: [
								{
									target: { id: only.id, revision: only.revision },
									set: { estimated_delivery_date: due }
								}
							]
						}
					}
				: {};

		const common: UpdateInput<'orders'> = {
			...input,
			...defaults,
			...repriced,
			...rebatched,
			...(old.kingdee && old.owner !== after.owner
				? { kingdee: { ...old.kingdee, owner_verified: false } }
				: {}),
			...(old.owner !== after.owner
				? { owner_name: args.movedOwnerNameById.get(after.owner) ?? null }
				: {}),
			ledger: admitted.source,
			...(movedParty ? { party_name: admitted.name } : {})
		};

		if (old.linked || !after.linked) {
			transformed.push(common);
			continue;
		}

		if (ORDER_TERMS.some((k) => input[k] !== undefined && input[k] !== old[k]))
			return { ok: false, key: 'errors.save_before_confirm' };
		if (!args.config) return { ok: false, key: 'errors.configuration_missing' };
		if (!own.length) return { ok: false, key: 'errors.lines_required' };
		if (own.some((l) => l.$approval)) return { ok: false, key: 'errors.lines_pending' };
		if (!old.warehouse) return { ok: false, key: 'errors.warehouse_required', field: 'warehouse' };
		if (!warehouse?.active) return { ok: false, key: 'errors.warehouse_inactive' };
		if (!old.payment_terms)
			return { ok: false, key: 'errors.payment_terms', field: 'payment_terms' };
		if (own.some((l) => !args.activeProducts.has(l.product)))
			return { ok: false, key: 'errors.product_inactive' };
		if (
			args.config.floor_rule === 'refuse' &&
			old.direction === 'sales' &&
			own.some((l) => {
				const floor = floorFor(old, warehouse?.group_code, l, args.floors);
				const floorNet = floor ? floorNetInUnit(floor, l.unit) : null;
				return (
					!floor ||
					floorNet === null ||
					quoteBelowFloor({ ...l, floor_net: floorNet }, old.tax_inclusive)
				);
			})
		)
			return { ok: false, key: 'errors.floor_below' };

		const mapping = args.resolveMapping({
			ledger: old.ledger,
			direction: old.direction,
			currency: old.currency,
			termsCode: args.termsById.get(old.payment_terms) ?? '',
			audited: false
		});
		if (mapping.kind === 'incomplete') return { ok: false, key: mapping.key };
		const write_target = mapping.kind === 'ready' ? mapping.target : null;

		const profile = args.profileOf.get(old.owner);
		if (write_target && !(profile?.kingdee_employee_id && profile.kingdee_department_id))
			return { ok: false, key: 'errors.kingdee_owner_unbound' };
		if (
			write_target &&
			old.logistics_handler &&
			!args.profileOf.get(old.logistics_handler)?.kingdee_biller_id
		)
			return {
				ok: false,
				key: 'errors.kingdee_logistics_unbound',
				field: 'logistics_handler'
			};

		transformed.push({
			...common,
			source_order_key: old.source_order_key ?? args.newSourceKey(),
			party_name: admitted.name,
			write_target
		});
	}

	const selling = collectOrderSellingDeltas(args.changes, args.byOrder);
	const holding = letGo.filter((line) => Number(line.reserved) > 0);
	return { ok: true, transformed, holding, selling };
}

/** True when a write comes from a Kingdee sync run rather than a member or automation. */
export const isOrderSyncActor = (actor: Actor): boolean =>
	actor.kind === 'system' && 'sync' in actor.by;

/** True when any row in an update batch is an unlinked order whose `source_order_key` is Kingdee-sealed. */
export const hasSealedKingdeeDraft = (
	changes: readonly {
		readonly before: Pick<OrderUpdateRow, 'linked' | 'source_order_key'>;
	}[]
): boolean =>
	changes.some(({ before }) => !before.linked && before.source_order_key?.startsWith('kingdee:'));

export type OrderCreateRow = {
	readonly linked?: boolean | undefined;
	readonly direction: StoredRow<'orders'>['direction'];
	readonly party: Id<'parties'>;
	readonly owner?: Id<'sys_user'> | undefined;
	readonly warehouse?: Id<'warehouses'> | null | undefined;
	readonly payment_terms?: Id<'settlements'> | null | undefined;
	readonly contact?: Id<'contacts'> | null | undefined;
	readonly logistics_handler?: Id<'sys_user'> | null | undefined;
	readonly source_order_key?: string | null | undefined;
};

export type OrderCreateSetShape = {
	readonly write_target?: unknown;
	readonly kingdee?: unknown;
	readonly ledger?: unknown;
	readonly party_name?: unknown;
	readonly owner_name?: unknown;
	readonly delivery_address?: string | null | undefined;
	readonly contact?: Id<'contacts'> | null | undefined;
	readonly logistics_handler?: Id<'sys_user'> | null | undefined;
	readonly source_order_key?: string | null | undefined;
	readonly lines?: readonly { readonly product: Id<'products'> }[] | undefined;
};

export type OrderCreateChange<TSet extends OrderCreateSetShape = OrderCreateSetShape> = {
	readonly after: OrderCreateRow;
	readonly set: TSet;
};

/** Validates that a create batch carries no sealed/confirmation fields and collects reference lookup IDs. */
export function collectOrderCreateLookups(changes: readonly OrderCreateChange[]):
	| { readonly ok: false; readonly key: 'errors.save_before_confirm' }
	| {
			readonly ok: true;
			readonly partyIds: readonly Id<'parties'>[];
			readonly warehouseIds: readonly Id<'warehouses'>[];
			readonly contactIds: readonly Id<'contacts'>[];
			readonly settlementIds: readonly Id<'settlements'>[];
			readonly ownerIds: readonly Id<'sys_user'>[];
			readonly lineProductIds: readonly Id<'products'>[];
			readonly handlerIds: readonly Id<'sys_user'>[];
	  } {
	if (
		changes.some(
			({ after, set }) =>
				after.linked !== false ||
				set.write_target ||
				set.kingdee ||
				set.ledger ||
				set.party_name ||
				set.owner_name
		)
	)
		return { ok: false, key: 'errors.save_before_confirm' };
	const rows = changes.map(({ after }) => after);
	return {
		ok: true,
		partyIds: [...new Set(rows.flatMap((r) => (r.party ? [r.party] : [])))],
		warehouseIds: [...new Set(rows.flatMap((r) => r.warehouse ?? []))],
		contactIds: rows.flatMap((r) => r.contact ?? []),
		settlementIds: [...new Set(rows.flatMap((r) => r.payment_terms ?? []))],
		ownerIds: [...new Set(rows.flatMap((r) => (r.owner ? [r.owner] : [])))],
		lineProductIds: [
			...new Set(
				changes.flatMap(({ after, set }) =>
					!after.logistics_handler && set.lines?.length ? set.lines.map((l) => l.product) : []
				)
			)
		],
		handlerIds: rows.flatMap((r) => r.logistics_handler ?? [])
	};
}

export type OrderCreateAssignment = {
	readonly brand: { readonly id: Id<'brands'> } | null;
	readonly profile: { readonly user_id: { readonly id: Id<'sys_user'> } | null } | null;
};

/** Validates an order create batch and derives default logistics handler, delivery address, contact, ledger, and cached names. */
export function evaluateOrderCreates<TSet extends OrderCreateSetShape>(args: {
	readonly changes: readonly OrderCreateChange<TSet>[];
	readonly parties: readonly OrderUpdatePartyRow[];
	readonly warehouses: readonly Pick<
		OrderUpdateWarehouseRow,
		'id' | 'source' | 'name' | 'address' | 'address_override'
	>[];
	readonly contacts: readonly OrderContact[];
	readonly settlements: readonly Pick<
		StoredRow<'settlements'>,
		'id' | 'name' | 'active' | 'archived'
	>[];
	readonly ownerUsers: readonly Pick<StoredRow<'sys_user'>, 'id' | 'name'>[];
	readonly products: readonly Pick<StoredRow<'products'>, 'id' | 'brand'>[];
	readonly brandAssignments: readonly OrderCreateAssignment[];
	readonly handlers: readonly Pick<Row<'sys_user'>, 'id' | 'team' | 'active'>[];
	readonly teams: readonly Pick<Row<'sys_team'>, 'id'>[];
	readonly newSourceKey: () => string;
}):
	| {
			readonly ok: true;
			readonly sets: readonly (TSet & {
				readonly logistics_handler?: Id<'sys_user'> | null | undefined;
				readonly delivery_address?: string | null | undefined;
				readonly contact?: Id<'contacts'> | null | undefined;
				readonly source_order_key: string;
				readonly ledger: StoredRow<'orders'>['ledger'];
				readonly party_name: string;
				readonly owner_name: string | null;
			})[];
	  }
	| OrderUpdateRefusal {
	const settlementById = new Map(args.settlements.map((s) => [s.id, s]));
	const ownerNameById = new Map(args.ownerUsers.map((u) => [u.id, u.name]));
	const brandOf = new Map(args.products.map(({ id, brand }) => [id, brand]));
	const out: (TSet & {
		readonly logistics_handler?: Id<'sys_user'> | null | undefined;
		readonly delivery_address?: string | null | undefined;
		readonly contact?: Id<'contacts'> | null | undefined;
		readonly source_order_key: string;
		readonly ledger: StoredRow<'orders'>['ledger'];
		readonly party_name: string;
		readonly owner_name: string | null;
	})[] = [];
	for (const { after: row, set } of args.changes) {
		if (!row.warehouse) return { ok: false, key: 'errors.warehouse_required', field: 'warehouse' };
		if (!row.payment_terms)
			return { ok: false, key: 'errors.payment_terms_required', field: 'payment_terms' };
		const settlement = settlementById.get(row.payment_terms);
		if (!settlement || !settlement.active || settlement.archived)
			return { ok: false, key: 'errors.payment_terms_archived', field: 'payment_terms' };
		if (row.logistics_handler && !logisticsStaff(args.handlers, args.teams, row.logistics_handler))
			return { ok: false, key: 'errors.logistics_handler', field: 'logistics_handler' };
		const matched = row.logistics_handler
			? null
			: brandHandlers(
					(set.lines ?? []).map(({ product }) => brandOf.get(product) ?? null),
					args.brandAssignments
				).lead;
		const warehouse = args.warehouses.find((w) => w.id === row.warehouse);
		const admitted = admitPartyCheck(
			args.parties.find((p) => p.id === row.party),
			row.direction,
			warehouse
		);
		if (!admitted.ok) return admitted;
		const party = admitted.party;
		if (row.contact && !args.contacts.some((c) => c.id === row.contact && c.party === row.party))
			return { ok: false, key: 'errors.contact_party', field: 'contact' };
		const deliveryDefault = defaultDeliveryAddress(row.direction, {
			warehouse: warehousePlace(warehouse),
			partyAddress: party.address,
			selfPickup: isSelfPickupTerms(settlement.name)
		});
		out.push({
			...set,
			...(matched ? { logistics_handler: matched } : {}),
			...(set.delivery_address === undefined && deliveryDefault !== null
				? { delivery_address: deliveryDefault }
				: {}),
			...(set.contact === undefined ? { contact: contactOf(args.contacts, row.party) } : {}),
			source_order_key: row.source_order_key ?? args.newSourceKey(),
			ledger: party.source,
			party_name: party.name,
			owner_name: row.owner ? (ownerNameById.get(row.owner) ?? null) : null
		});
	}
	return { ok: true, sets: out };
}

export type OrderFloorQuery = {
	readonly currency: Row<'orders'>['currency'];
	readonly group_code: string;
	readonly on: PlainDate;
	readonly products: readonly Id<'products'>[];
};

/** Computes the product IDs and pricing-floor scopes that must be read before confirming orders. */
export function planConfirmingReads(
	confirming: readonly Pick<
		OrderUpdateRow,
		'id' | 'direction' | 'warehouse' | 'currency' | 'ordered_on'
	>[],
	byOrder: ReadonlyMap<Id<'orders'>, readonly Pick<OrderUpdateLineRow, 'product'>[]>,
	byWarehouse: ReadonlyMap<Id<'warehouses'>, Pick<OrderUpdateWarehouseRow, 'group_code'>>,
	floorRule: string | undefined
): {
	readonly productIds: readonly Id<'products'>[];
	readonly floorQueries: readonly OrderFloorQuery[];
} {
	const productIds = [
		...new Set(confirming.flatMap((order) => (byOrder.get(order.id) ?? []).map((l) => l.product)))
	];
	const floorQueries =
		floorRule === 'refuse'
			? confirming.flatMap((order) => {
					const group = order.warehouse ? byWarehouse.get(order.warehouse)?.group_code : undefined;
					return order.direction === 'sales' && group
						? [
								{
									currency: order.currency,
									group_code: group,
									on: order.ordered_on,
									products: (byOrder.get(order.id) ?? []).map((line) => line.product)
								}
							]
						: [];
				})
			: [];
	return { productIds, floorQueries };
}

/** Attaches the carried `order_lines` reservation-release writes when an order update frees reserved stock. */
export function orderUpdateTransformResult<TSet>(
	sets: readonly TSet[],
	holding: readonly Pick<StoredRow<'order_lines'>, 'id' | 'revision'>[]
) {
	return holding.length > 0
		? {
				sets,
				with: {
					order_lines: {
						update: holding.map(({ id, revision }) => ({
							target: { id, revision },
							set: { reserved: '0.000' }
						}))
					}
				}
			}
		: sets;
}
