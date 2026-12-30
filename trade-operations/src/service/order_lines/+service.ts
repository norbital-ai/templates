// Pure zero-runtime-dep `order_lines` lifecycle validation, batch planning, reservation lowering, and notice event rules.
import {
	DECIMAL_ZERO,
	PlainDate,
	cmpDecimal,
	parseDecimalUnsafe,
	subDecimal,
	type Id,
	type ScaledDecimal
} from '@norbital-ai/fuselage/pure';
import type { Actor, Row, StoredRow } from '@norbital-ai/fuselage';
import {
	amount,
	lineFact,
	lineFacts,
	moved,
	type DirectOrderEvent
} from '../order_notices/+service.js';
import {
	evaluateReserveRefusal,
	reservedAfter,
	sameDecimalText,
	within,
	type OrderLineAmounts,
	type OrderLinePricingInput,
	type PricedOrderLineRow,
	type ReserveRefusalKey
} from '../order_pricing/+service.js';
import type { LinePurchaseLinkEntry } from '../purchase_link/+service.js';
import { computeOpenQty, fixedQty3 } from '../quantities/+service.js';
import type { Reserving, Selling } from '../reservation/+service.js';

/** An order whose lines Kingdee's read brings in within this time of it came in with them. */
export const BROUGHT_IN_MS = 60 * 60 * 1000;

/** An order Kingdee dates earlier than this many days ago is one of its older ones, read for the first time: no news. */
export const RECENT_DAYS = 7;

export type OrderLineActorInfo = {
	readonly isSystem: boolean;
	readonly isSync: boolean;
	readonly isGiveAutomation: boolean;
	readonly checkReserve: boolean;
	readonly memberId: Id<'sys_user'> | null;
};

/** Classifies a write/effect actor for `order_lines` authority, sync, and `give_reserved` bypass rules. */
export function classifyOrderLineActor(actor: Actor): OrderLineActorInfo {
	const isSystem = actor.kind === 'system';
	const isSync = actor.kind === 'system' && 'sync' in actor.by;
	const isGiveAutomation =
		actor.kind === 'system' && 'automation' in actor.by && actor.by.automation === 'give_reserved';
	return {
		isSystem,
		isSync,
		isGiveAutomation,
		checkReserve: !isSystem || isGiveAutomation,
		memberId: actor.kind === 'member' ? actor.id : null
	};
}

export type OrderLinePreflightRefusal =
	| { readonly key: 'errors.line_basis_locked'; readonly field: 'product' }
	| { readonly key: 'errors.evidence_sealed' };

/** Refuses non-system creates attempting to write sealed Kingdee delivery/closure evidence. */
export function validateCreateOrderLinePreflight(
	changes: readonly {
		readonly set: {
			readonly shipped_quantity?: string | null | undefined;
			readonly line_closed?: boolean | null | undefined;
		};
	}[],
	isSystem: boolean
): OrderLinePreflightRefusal | null {
	if (
		!isSystem &&
		changes.some(({ set }) => set.shipped_quantity != null || set.line_closed != null)
	) {
		return { key: 'errors.evidence_sealed' };
	}
	return null;
}

/** Refuses non-system updates that change a line's product basis or write sealed Kingdee delivery/closure evidence. */
export function validateUpdateOrderLinePreflight(
	changes: readonly {
		readonly before: {
			readonly product: Id<'products'>;
			readonly shipped_quantity: string | null;
			readonly line_closed: boolean | null;
		};
		readonly set: {
			readonly product?: Id<'products'> | undefined;
			readonly shipped_quantity?: string | null | undefined;
			readonly line_closed?: boolean | null | undefined;
		};
	}[],
	isSystem: boolean
): OrderLinePreflightRefusal | null {
	if (isSystem) return null;
	if (
		changes.some(({ before, set }) => set.product !== undefined && set.product !== before.product)
	)
		return { key: 'errors.line_basis_locked', field: 'product' };
	if (
		changes.some(
			({ before, set }) =>
				(set.shipped_quantity !== undefined && set.shipped_quantity !== before.shipped_quantity) ||
				(set.line_closed !== undefined && set.line_closed !== before.line_closed)
		)
	)
		return { key: 'errors.evidence_sealed' };
	return null;
}

const heldAmounts = (
	isSystem: boolean,
	row: {
		readonly source_entry_id?: string | null | undefined;
		readonly net?: OrderLineAmounts['net'] | null | undefined;
		readonly tax?: OrderLineAmounts['tax'] | null | undefined;
		readonly total?: OrderLineAmounts['total'] | null | undefined;
	}
): OrderLineAmounts | undefined =>
	isSystem && row.source_entry_id && row.net != null && row.tax != null && row.total != null
		? { net: row.net, tax: row.tax, total: row.total }
		: undefined;

/** Projects `order_lines.create` changes into `OrderLinePricingInput` rows, preserving Kingdee-held amounts for system writes. */
export function buildCreatePricingInputs(
	changes: readonly {
		readonly after: OrderLinePricingInput['cells'] & {
			readonly order: Id<'orders'>;
			readonly group?: Id<'order_groups'> | null | undefined;
			readonly batch_sequence?: number | null | undefined;
			readonly product: Id<'products'>;
			readonly source_entry_id?: string | null | undefined;
			readonly net?: OrderLineAmounts['net'] | null | undefined;
			readonly tax?: OrderLineAmounts['tax'] | null | undefined;
			readonly total?: OrderLineAmounts['total'] | null | undefined;
		};
	}[],
	isSystem: boolean
): readonly OrderLinePricingInput[] {
	return changes.map(({ after: row }) => ({
		order: row.order,
		group: row.group ?? null,
		batch_sequence: row.batch_sequence ?? null,
		product: row.product,
		cells: row,
		before: null,
		held: heldAmounts(isSystem, row),
		...(row.source_entry_id !== undefined ? { source_entry_id: row.source_entry_id } : {})
	}));
}

/** Projects `order_lines.update` changes into `OrderLinePricingInput` rows, resolving group vs `batch_sequence` precedence. */
export function buildUpdatePricingInputs(
	changes: readonly {
		readonly before: NonNullable<OrderLinePricingInput['before']> & {
			readonly order: Id<'orders'>;
		};
		readonly set: OrderLinePricingInput['cells'] & {
			readonly group?: Id<'order_groups'> | null | undefined;
			readonly batch_sequence?: number | null | undefined;
			readonly product?: Id<'products'> | undefined;
			readonly source_entry_id?: string | null | undefined;
			readonly net?: OrderLineAmounts['net'] | null | undefined;
			readonly tax?: OrderLineAmounts['tax'] | null | undefined;
			readonly total?: OrderLineAmounts['total'] | null | undefined;
		};
	}[],
	isSystem: boolean
): readonly OrderLinePricingInput[] {
	return changes.map(({ before, set }) => ({
		order: before.order,
		group: set.batch_sequence != null ? null : set.group !== undefined ? set.group : before.group,
		batch_sequence: set.batch_sequence ?? null,
		product: set.product ?? before.product,
		cells: set,
		before,
		held: heldAmounts(isSystem, set),
		...(set.source_entry_id !== undefined ? { source_entry_id: set.source_entry_id } : {})
	}));
}

/** Builds SO -> PO validation/sync entries for non-system `order_lines.create` batches. */
export function buildCreatePurchaseLinkEntries(
	changes: readonly {
		readonly set: { readonly purchase_order_no?: string | null | undefined };
		readonly after: {
			readonly order: Id<'orders'>;
			readonly product: Id<'products'>;
			readonly purchase_order?: Id<'orders'> | null | undefined;
			readonly purchase_order_line?: Id<'order_lines'> | null | undefined;
		};
	}[],
	orderById: ReadonlyMap<Id<'orders'>, Pick<StoredRow<'orders'>, 'direction' | 'ledger'>>,
	isSystem: boolean
): readonly LinePurchaseLinkEntry[] {
	if (isSystem) return [];
	return changes.flatMap(({ set, after }, row) => {
		const order = orderById.get(after.order);
		return order
			? [
					{
						row,
						order,
						product: after.product,
						beforePo: null,
						afterPo: after.purchase_order ?? null,
						afterPoLine: after.purchase_order_line ?? null,
						beforeNo: null,
						setNo: set.purchase_order_no
					}
				]
			: [];
	});
}

/** Builds SO -> PO validation/sync entries for non-system `order_lines.update` rows that touch any PO link field. */
export function buildUpdatePurchaseLinkEntries(
	changes: readonly {
		readonly before: {
			readonly order: Id<'orders'>;
			readonly product: Id<'products'>;
			readonly purchase_order: Id<'orders'> | null;
			readonly purchase_order_no: string | null;
		};
		readonly set: {
			readonly product?: Id<'products'> | undefined;
			readonly purchase_order?: Id<'orders'> | null | undefined;
			readonly purchase_order_line?: Id<'order_lines'> | null | undefined;
			readonly purchase_order_no?: string | null | undefined;
		};
		readonly after: {
			readonly purchase_order?: Id<'orders'> | null | undefined;
			readonly purchase_order_line?: Id<'order_lines'> | null | undefined;
		};
	}[],
	orderById: ReadonlyMap<Id<'orders'>, Pick<StoredRow<'orders'>, 'direction' | 'ledger'>>,
	isSystem: boolean
): readonly LinePurchaseLinkEntry[] {
	if (isSystem) return [];
	return changes.flatMap(({ before, set, after }, row) => {
		if (
			set.purchase_order === undefined &&
			set.purchase_order_line === undefined &&
			set.purchase_order_no === undefined
		) {
			return [];
		}
		const order = orderById.get(before.order);
		return order
			? [
					{
						row,
						order,
						product: set.product ?? before.product,
						beforePo: before.purchase_order,
						afterPo: after.purchase_order ?? null,
						afterPoLine: after.purchase_order_line ?? null,
						beforeNo: before.purchase_order_no,
						setNo: set.purchase_order_no
					}
				]
			: [];
	});
}

export type OrderLineWriteRefusalKey =
	'errors.order_archived' | 'errors.estimated_payment_purchasing_only' | ReserveRefusalKey;

export type OrderLineWriteRefusal = {
	readonly ok: false;
	readonly key: OrderLineWriteRefusalKey;
	readonly row: number;
	readonly field?: 'estimated_payment_date' | 'reserved';
};

export type OrderLineContextOrder = Pick<
	StoredRow<'orders'>,
	'id' | 'direction' | 'owner' | 'ordered_on' | 'warehouse' | 'estimated_delivery_date' | 'kingdee'
>;

export type OrderLineContextGroup = Pick<
	StoredRow<'order_groups'>,
	'id' | 'estimated_delivery_date'
>;

export type CreateOrderLineSetBase = {
	readonly estimated_payment_date?: PlainDate | null | undefined;
	readonly batch_sequence?: number | null | undefined;
	readonly line_key?: string | null | undefined;
};

export type CreateOrderLineResultSet<TSet> = TSet &
	PricedOrderLineRow & {
		readonly purchase_order_no?: string | null;
		readonly group?: Id<'order_groups'>;
		readonly batch_sequence?: null;
		readonly line_key: string;
		readonly reserved?: string;
	};

/** Evaluates per-row create guards, batch-sequence linking, reservation/selling-limit inputs, and derived write patches. */
export function evaluateCreateOrderLines<TSet extends CreateOrderLineSetBase>(args: {
	readonly changes: readonly {
		readonly set: TSet;
		readonly after: {
			readonly id: Id<'order_lines'>;
			readonly order: Id<'orders'>;
			readonly group?: Id<'order_groups'> | null | undefined;
			readonly batch_sequence?: number | null | undefined;
			readonly product: Id<'products'>;
			readonly shipped_quantity?: string | null | undefined;
			readonly line_closed?: boolean | null | undefined;
			readonly reserved?: string | number | null | undefined;
		};
		readonly lineKey: string;
	}[];
	readonly computed: readonly PricedOrderLineRow[];
	readonly actor: OrderLineActorInfo;
	readonly orderById: ReadonlyMap<Id<'orders'>, OrderLineContextOrder>;
	readonly groupById: ReadonlyMap<Id<'order_groups'>, OrderLineContextGroup>;
	readonly groupByOrderSeq: ReadonlyMap<string, OrderLineContextGroup>;
	readonly syncedPoNos: ReadonlyMap<number, string | null>;
}):
	| {
			readonly ok: true;
			readonly sets: readonly CreateOrderLineResultSet<TSet>[];
			readonly reserving: readonly Reserving[];
			readonly selling: readonly Selling[];
	  }
	| OrderLineWriteRefusal {
	const sets: CreateOrderLineResultSet<TSet>[] = [];
	const reserving: Reserving[] = [];
	const selling: Selling[] = [];

	for (const [i, { set, after, lineKey }] of args.changes.entries()) {
		const derivedRow = args.computed[i];
		if (!derivedRow) continue;
		const order = args.orderById.get(after.order);
		if (!order) return { ok: false, key: 'errors.order_archived', row: i };
		if (
			!args.actor.isSystem &&
			set.estimated_payment_date != null &&
			order.direction !== 'purchasing'
		) {
			return {
				ok: false,
				key: 'errors.estimated_payment_purchasing_only',
				row: i,
				field: 'estimated_payment_date'
			};
		}
		const resolvedGroup = after.group
			? args.groupById.get(after.group)
			: after.batch_sequence != null
				? args.groupByOrderSeq.get(`${after.order}:${after.batch_sequence}`)
				: undefined;
		const leaves = {
			quantity: derivedRow.quantity,
			shipped_quantity: after.shipped_quantity ?? null,
			line_closed: after.line_closed ?? null,
			reserved: after.reserved ?? null
		};
		const kept = reservedAfter(leaves);
		if (!args.actor.isSystem) {
			const refusal = evaluateReserveRefusal({
				actorMemberId: args.actor.memberId,
				order,
				beforeReserved: null,
				afterReserved: leaves.reserved,
				kept,
				checkOwner: true
			});
			if (refusal) return { ok: false, key: refusal, row: i, field: 'reserved' };
		}
		if (order.direction === 'sales' && !args.actor.isSystem) {
			selling.push({
				row: i,
				line: after.id,
				owner: order.owner,
				on: order.ordered_on,
				quantity: derivedRow.quantity,
				unit: derivedRow.unit,
				was: null
			});
			reserving.push({
				row: i,
				line: null,
				product: after.product,
				order: after.order,
				warehouse: order.warehouse,
				date: resolvedGroup?.estimated_delivery_date ?? order.estimated_delivery_date ?? null,
				beforeDate: null,
				unit: derivedRow.unit,
				open: fixedQty3(computeOpenQty(leaves)),
				reserved: fixedQty3(kept),
				beforeReserved: '0',
				raised: cmpDecimal(kept, DECIMAL_ZERO) > 0
			});
		}
		const syncedNo = args.syncedPoNos.get(i);
		sets.push({
			...set,
			...(args.syncedPoNos.has(i) ? { purchase_order_no: syncedNo ?? null } : {}),
			...(resolvedGroup && !after.group ? { group: resolvedGroup.id } : {}),
			...(!args.actor.isSync && set.batch_sequence !== undefined ? { batch_sequence: null } : {}),
			line_key: lineKey,
			...(args.actor.isSync ? {} : { reserved: fixedQty3(kept) }),
			...derivedRow
		});
	}
	return { ok: true, sets, reserving, selling };
}

export type UpdateOrderLineSetBase = {
	readonly estimated_payment_date?: PlainDate | null | undefined;
	readonly batch_sequence?: number | null | undefined;
	readonly reserved?: string | undefined;
};

export type UpdateOrderLineResultSet<TSet> = TSet &
	PricedOrderLineRow & {
		readonly purchase_order_no?: string | null;
		readonly group?: Id<'order_groups'>;
		readonly batch_sequence?: null;
		readonly reserved?: string;
	};

/** Evaluates per-row update guards, batch-sequence linking, reservation/selling-limit inputs, and derived write patches. */
export function evaluateUpdateOrderLines<TSet extends UpdateOrderLineSetBase>(args: {
	readonly changes: readonly {
		readonly before: {
			readonly id: Id<'order_lines'>;
			readonly order: Id<'orders'>;
			readonly product: Id<'products'>;
			readonly group: Id<'order_groups'> | null;
			readonly quantity: string;
			readonly reserved: string;
		};
		readonly set: TSet;
		readonly after: {
			readonly group?: Id<'order_groups'> | null | undefined;
			readonly shipped_quantity?: string | null | undefined;
			readonly line_closed?: boolean | null | undefined;
			readonly reserved?: string | number | null | undefined;
		};
	}[];
	readonly computed: readonly PricedOrderLineRow[];
	readonly actor: OrderLineActorInfo;
	readonly orderById: ReadonlyMap<Id<'orders'>, OrderLineContextOrder>;
	readonly groupById: ReadonlyMap<Id<'order_groups'>, OrderLineContextGroup>;
	readonly groupByOrderSeq: ReadonlyMap<string, OrderLineContextGroup>;
	readonly syncedPoNos: ReadonlyMap<number, string | null>;
}):
	| {
			readonly ok: true;
			readonly sets: readonly UpdateOrderLineResultSet<TSet>[];
			readonly reserving: readonly Reserving[];
			readonly selling: readonly Selling[];
	  }
	| OrderLineWriteRefusal {
	const sets: UpdateOrderLineResultSet<TSet>[] = [];
	const reserving: Reserving[] = [];
	const selling: Selling[] = [];

	for (const [i, { before, set, after }] of args.changes.entries()) {
		const derivedRow = args.computed[i];
		if (!derivedRow) continue;
		const order = args.orderById.get(before.order);
		if (!order) return { ok: false, key: 'errors.order_archived', row: i };
		if (
			!args.actor.isSystem &&
			set.estimated_payment_date != null &&
			order.direction !== 'purchasing'
		) {
			return {
				ok: false,
				key: 'errors.estimated_payment_purchasing_only',
				row: i,
				field: 'estimated_payment_date'
			};
		}
		const added =
			set.batch_sequence != null
				? args.groupByOrderSeq.get(`${before.order}:${set.batch_sequence}`)
				: undefined;
		const batch = added ?? (after.group ? args.groupById.get(after.group) : undefined);
		const beforeBatch = before.group ? args.groupById.get(before.group) : undefined;
		const leaves = {
			quantity: derivedRow.quantity,
			shipped_quantity: after.shipped_quantity ?? null,
			line_closed: after.line_closed ?? null,
			reserved: after.reserved ?? null
		};
		const kept = reservedAfter(leaves);
		if (args.actor.checkReserve && set.reserved !== undefined) {
			const refusal = evaluateReserveRefusal({
				actorMemberId: args.actor.memberId,
				order,
				beforeReserved: before.reserved,
				afterReserved: leaves.reserved,
				kept,
				checkOwner: !args.actor.isGiveAutomation
			});
			if (refusal) return { ok: false, key: refusal, row: i, field: 'reserved' };
		}
		if (order.direction === 'sales') {
			if (!args.actor.isSystem) {
				const sale = { owner: order.owner, on: order.ordered_on, unit: derivedRow.unit };
				selling.push({
					...sale,
					row: i,
					line: before.id,
					quantity: derivedRow.quantity,
					was: { ...sale, quantity: before.quantity }
				});
			}
			if (args.actor.checkReserve) {
				reserving.push({
					row: i,
					line: before.id,
					product: before.product,
					order: before.order,
					warehouse: order.warehouse,
					date: batch?.estimated_delivery_date ?? order.estimated_delivery_date ?? null,
					beforeDate: beforeBatch?.estimated_delivery_date ?? order.estimated_delivery_date ?? null,
					unit: derivedRow.unit,
					open: fixedQty3(computeOpenQty(leaves)),
					reserved: fixedQty3(kept),
					beforeReserved: before.reserved,
					raised: cmpDecimal(kept, parseDecimalUnsafe(before.reserved)) > 0
				});
			}
		}
		const syncedNo = args.syncedPoNos.get(i);
		sets.push({
			...set,
			...(args.syncedPoNos.has(i) ? { purchase_order_no: syncedNo ?? null } : {}),
			...(added ? { group: added.id } : {}),
			...(set.batch_sequence !== undefined ? { batch_sequence: null } : {}),
			...(!args.actor.isSync &&
			(set.reserved !== undefined || !sameDecimalText(fixedQty3(kept), before.reserved))
				? { reserved: fixedQty3(kept) }
				: {}),
			...derivedRow
		});
	}
	return { ok: true, sets, reserving, selling };
}

// ── Effect notice-building & post-sync reconciliation kernels ──

export type LineEditNoticeRow = Pick<
	Row<'order_lines'>,
	| 'id'
	| 'order'
	| 'group'
	| 'updated_at'
	| 'product_name'
	| 'product'
	| 'quantity'
	| 'unit'
	| 'unit_price'
	| 'discount_pct'
	| 'tax_rate'
	| 'packaging'
	| 'purchase_order_no'
>;

/** Collects deduplicated order IDs and changed batch-group IDs for line edit notices. */
export function collectLineEditNoticeTargets(
	changes: readonly {
		readonly before: { readonly group: Id<'order_groups'> | null };
		readonly after: { readonly order: Id<'orders'>; readonly group: Id<'order_groups'> | null };
	}[]
): {
	readonly orderIds: readonly Id<'orders'>[];
	readonly groupIds: readonly Id<'order_groups'>[];
} {
	const orderIds = [...new Set(changes.map(({ after }) => after.order))];
	const groupIds = [
		...new Set(
			changes.flatMap(({ before, after }) =>
				before.group === after.group ? [] : [before.group ?? [], after.group ?? []].flat()
			)
		)
	];
	return { orderIds, groupIds };
}

/** Builds order-edited notice events for line edits, skipping orders whose header terms changed in the same write. */
export function buildLineEditEvents(args: {
	readonly changes: readonly {
		readonly before: LineEditNoticeRow;
		readonly after: LineEditNoticeRow;
	}[];
	readonly groupDates: ReadonlyMap<Id<'order_groups'>, PlainDate>;
	readonly headerEdited: ReadonlySet<Id<'orders'>>;
}): readonly DirectOrderEvent[] {
	return args.changes.flatMap(({ before, after }): readonly DirectOrderEvent[] => {
		if (args.headerEdited.has(after.order)) return [];
		const was = before.group ? args.groupDates.get(before.group) : undefined;
		const is = after.group ? args.groupDates.get(after.group) : undefined;
		const facts = [
			...lineFacts(before, after),
			...(is !== undefined && is !== was ? [`${after.product_name} ${moved(was, is)}`] : [])
		];
		return facts.length > 0
			? [
					{
						action: 'edited' as const,
						order: after.order,
						facts,
						recordIds: [after.id, after.order],
						at: after.updated_at
					}
				]
			: [];
	});
}

export type LineCreateNoticeRow = Pick<
	Row<'order_lines'>,
	| 'id'
	| 'order'
	| 'created_at'
	| 'product_name'
	| 'product'
	| 'quantity'
	| 'unit'
	| 'unit_price'
	| 'discount_pct'
	| 'tax_rate'
	| 'packaging'
	| 'purchase_order_no'
>;

export type LineCreateNoticeOrder = Pick<
	Row<'orders'>,
	'id' | 'created_at' | 'ordered_on' | 'active'
>;

/** Builds order-created / order-edited notice events for newly created `order_lines`. */
export function buildLineCreateEvents(args: {
	readonly changes: readonly { readonly after: LineCreateNoticeRow }[];
	readonly ordersById: ReadonlyMap<Id<'orders'>, LineCreateNoticeOrder>;
	readonly isSync: boolean;
	readonly today: PlainDate;
	readonly headerEdited: ReadonlySet<Id<'orders'>>;
}): readonly DirectOrderEvent[] {
	return args.changes.flatMap(({ after }): readonly DirectOrderEvent[] => {
		const order = args.ordersById.get(after.order);
		if (!order) return [];
		const age = Date.parse(after.created_at) - Date.parse(order.created_at);
		if (age <= (args.isSync ? BROUGHT_IN_MS : 0)) {
			return args.isSync && PlainDate.diffDays(args.today, order.ordered_on) <= RECENT_DAYS
				? [
						{
							action: 'created' as const,
							order: after.order,
							recordIds: [after.id, after.order],
							at: after.created_at,
							dedupe: `created:${after.order}`
						}
					]
				: [];
		}
		if (args.headerEdited.has(after.order)) return [];
		return order.active
			? [
					{
						action: 'edited' as const,
						order: after.order,
						facts: [`+ ${lineFact(after)}`],
						recordIds: [after.id, after.order],
						at: after.created_at
					}
				]
			: [];
	});
}

/** Selects synced `after` rows whose `purchase_order_no` changed (returning `[]` for non-sync actors). */
export function selectSyncedPurchaseOrderNoChanges<
	TRow extends { readonly purchase_order_no: string | null }
>(
	changes: readonly { readonly before: TRow; readonly after: TRow }[],
	isSync: boolean
): readonly TRow[] {
	if (!isSync) return [];
	return changes
		.filter(
			({ before, after }) =>
				(before.purchase_order_no ?? null) !== (after.purchase_order_no ?? null)
		)
		.map(({ after }) => after);
}

export type ReservationLoweringCap = {
	readonly id: Id<'order_lines'>;
	readonly most: ScaledDecimal;
};

/**
 * Computes lowered reservation ceilings after Kingdee shipments/closures/quantity changes:
 * goods shipped out consume the reservation first, and remaining reservation is clamped to `computeOpenQty(after)`.
 */
export function computeLoweredReservationCaps(
	changes: readonly {
		readonly before: {
			readonly reserved: string;
			readonly shipped_quantity: string | null;
		};
		readonly after: {
			readonly id: Id<'order_lines'>;
			readonly quantity: string;
			readonly shipped_quantity: string | null;
			readonly line_closed: boolean | null;
		};
	}[]
): readonly ReservationLoweringCap[] {
	return changes.flatMap(({ before, after }) => {
		const kept = parseDecimalUnsafe(before.reserved);
		const left = subDecimal(
			parseDecimalUnsafe(after.shipped_quantity ?? '0'),
			parseDecimalUnsafe(before.shipped_quantity ?? '0')
		);
		const rest = cmpDecimal(left, DECIMAL_ZERO) > 0 ? subDecimal(kept, left) : kept;
		const most = within(rest, computeOpenQty(after));
		return cmpDecimal(most, kept) < 0 ? [{ id: after.id, most }] : [];
	});
}

/** Plans idempotent retry-safe reservation lowering CAS updates against currently persisted rows. */
export function planReservationLoweringUpdates(
	currentRows: readonly {
		readonly id: Id<'order_lines'>;
		readonly revision: number;
		readonly reserved: string;
	}[],
	caps: readonly ReservationLoweringCap[]
): readonly {
	readonly target: { readonly id: Id<'order_lines'>; readonly revision: number };
	readonly set: { readonly reserved: string };
}[] {
	const capById = new Map(caps.map(({ id, most }) => [id, most]));
	return currentRows.flatMap(({ id, revision, reserved }) => {
		const most = capById.get(id);
		return most !== undefined && cmpDecimal(parseDecimalUnsafe(reserved), most) > 0
			? [{ target: { id, revision }, set: { reserved: fixedQty3(most) } }]
			: [];
	});
}

const beyondQuantity = (
	line: Pick<StoredRow<'order_lines'>, 'quantity' | 'shipped_quantity'>
): boolean => Number(line.shipped_quantity ?? 0) > Number(line.quantity);

/** Builds edge-triggered `over_shipped` order notice events when Kingdee reports shipment exceeding ordered quantity. */
export function buildOverShippedEvents(
	changes: readonly {
		readonly before: Pick<StoredRow<'order_lines'>, 'quantity' | 'shipped_quantity'>;
		readonly after: Pick<
			StoredRow<'order_lines'>,
			'id' | 'order' | 'product_name' | 'unit' | 'quantity' | 'shipped_quantity'
		>;
	}[]
): readonly DirectOrderEvent[] {
	return changes
		.filter(({ before, after }) => beyondQuantity(after) && !beyondQuantity(before))
		.map(({ after }) => ({
			action: 'over_shipped' as const,
			order: after.order,
			facts: [
				`${after.product_name} ${amount(after.shipped_quantity ?? '0', after.unit)} > ${amount(after.quantity, after.unit)}`
			],
			dedupe: `over_shipped:${after.id}:${after.shipped_quantity ?? '0'}`
		}));
}
