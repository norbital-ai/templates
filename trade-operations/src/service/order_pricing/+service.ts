// Pure zero-runtime-dep order line validation, floor pricing, and reservation guard service.
import {
	DECIMAL_ZERO,
	cmpDecimal,
	parseDecimalUnsafe,
	type Id,
	type ScaledDecimal
} from '@norbital-ai/fuselage/pure';
import type { Row, StoredRow } from '@norbital-ai/fuselage';
import {
	floorFor,
	floorNetInUnit,
	price,
	quoteBelowFloor,
	type Floor,
	type PricedFloorScope
} from '../commercial/+service.js';
import { kingdeeEnded } from '../order_state/+service.js';
import { computeOpenQty } from '../quantities/+service.js';

const HUNDRED: ScaledDecimal = { value: 100n, scale: 0 };

export const LINE_CELLS = ['quantity', 'unit_price', 'discount_pct', 'tax_rate'] as const;
export const LINE_NOTES = [
	'packaging',
	'purchase_order',
	'purchase_order_line',
	'purchase_order_no'
] as const;

export const sameDecimalText = (left: string, right: string): boolean =>
	cmpDecimal(parseDecimalUnsafe(left), parseDecimalUnsafe(right)) === 0;

export const within = (value: ScaledDecimal, open: ScaledDecimal): ScaledDecimal =>
	cmpDecimal(value, DECIMAL_ZERO) < 0 ? DECIMAL_ZERO : cmpDecimal(value, open) > 0 ? open : value;

/**
 * What is reserved for a line once a write stands: what was asked, and never more than it still has to ship.
 */
export const reservedAfter = (
	after: Parameters<typeof computeOpenQty>[0] & { readonly reserved?: string | number | null }
): ScaledDecimal =>
	within(parseDecimalUnsafe(String(after.reserved ?? '0')), computeOpenQty(after));

export type ReserveRefusalKey =
	| 'errors.reserve_above_open'
	| 'errors.reserve_sales_only'
	| 'errors.kingdee_ended'
	| 'errors.reserve_owner_only';

/**
 * Why a person may not leave this reserved for a line, or `null`.
 */
export function evaluateReserveRefusal(args: {
	readonly actorMemberId: Id<'sys_user'> | null;
	readonly order: Pick<StoredRow<'orders'>, 'direction' | 'owner' | 'kingdee'>;
	readonly beforeReserved: string | null;
	readonly afterReserved: string | number | null | undefined;
	readonly kept: ScaledDecimal;
	readonly checkOwner?: boolean;
}): ReserveRefusalKey | null {
	const asked = parseDecimalUnsafe(String(args.afterReserved ?? '0'));
	const was = parseDecimalUnsafe(args.beforeReserved ?? '0');
	if (cmpDecimal(asked, args.kept) > 0) return 'errors.reserve_above_open';
	if (cmpDecimal(asked, DECIMAL_ZERO) > 0 && args.order.direction !== 'sales')
		return 'errors.reserve_sales_only';
	if (cmpDecimal(asked, was) > 0 && kingdeeEnded(args.order)) return 'errors.kingdee_ended';
	if (
		(args.checkOwner ?? true) &&
		cmpDecimal(asked, was) < 0 &&
		!(args.actorMemberId !== null && args.actorMemberId === args.order.owner)
	)
		return 'errors.reserve_owner_only';
	return null;
}

export type OrderLineAmounts = Pick<StoredRow<'order_lines'>, 'net' | 'tax' | 'total'>;

export type OrderLinePricingInput = {
	readonly order: Id<'orders'>;
	readonly group: Id<'order_groups'> | null;
	readonly batch_sequence?: number | null;
	readonly product: Id<'products'>;
	readonly cells: { readonly [K in (typeof LINE_CELLS)[number]]?: string | null } & Partial<
		Pick<StoredRow<'order_lines'>, (typeof LINE_NOTES)[number]>
	>;
	readonly before: Pick<
		StoredRow<'order_lines'>,
		| 'product'
		| 'product_code'
		| 'product_name'
		| 'product_spec'
		| 'unit'
		| 'quantity'
		| 'unit_price'
		| 'discount_pct'
		| 'tax_rate'
		| 'packaging'
		| 'purchase_order'
		| 'purchase_order_line'
		| 'purchase_order_no'
		| 'shipped_quantity'
		| 'source_entry_id'
		| 'group'
	> | null;
	readonly source_entry_id?: string | null;
	readonly held?: OrderLineAmounts | undefined;
};

export type PricedOrderLineRow = Pick<
	StoredRow<'order_lines'>,
	| 'source_entry_id'
	| 'quantity'
	| 'unit_price'
	| 'discount_pct'
	| 'tax_rate'
	| 'product_code'
	| 'product_name'
	| 'product_spec'
	| 'unit'
	| 'currency'
	| 'net'
	| 'tax'
	| 'total'
	| 'floor_net'
	| 'floor_on'
>;

export type OrderLinePricingRefusalKey =
	| 'errors.order_archived'
	| 'errors.group_order_mismatch'
	| 'errors.evidence_sealed'
	| 'errors.product_inactive'
	| 'errors.ledger_mismatch'
	| 'errors.unit_mismatch'
	| 'errors.percentage'
	| 'errors.quantity_positive'
	| 'errors.kingdee_ended'
	| 'errors.quantity_shipped'
	| 'errors.price_required'
	| 'errors.floor_missing'
	| 'errors.floor_below';

export type OrderLinePricingRefusal = {
	readonly ok: false;
	readonly key: OrderLinePricingRefusalKey;
	readonly field?: 'group' | 'product' | 'tax_rate' | 'quantity' | 'unit_price';
};

export type PricingOrderRow = Pick<
	StoredRow<'orders'>,
	| 'id'
	| 'archived'
	| 'linked'
	| 'source_order_key'
	| 'ledger'
	| 'direction'
	| 'currency'
	| 'tax_inclusive'
	| 'ordered_on'
	| 'warehouse'
	| 'kingdee'
>;

export type PricingProductRow = Pick<
	StoredRow<'products'>,
	'id' | 'active' | 'source' | 'unit' | 'tax_rate' | 'external_code' | 'name' | 'spec'
>;

export type PricingGroupRow = Pick<StoredRow<'order_groups'>, 'id' | 'order' | 'sequence'>;

/** Collects deduplicated order/product lookup IDs and whether order-group lookup is needed for pricing a write batch. */
export function planPricingLookups(lines: readonly OrderLinePricingInput[]): {
	readonly orderIds: readonly Id<'orders'>[];
	readonly productIds: readonly Id<'products'>[];
	readonly needGroups: boolean;
} {
	const orderIds = [...new Set(lines.flatMap((l) => (l.order ? [l.order] : [])))];
	const productIds = [...new Set(lines.flatMap((l) => (l.product ? [l.product] : [])))];
	const needGroups = lines.some(
		(l) => Boolean(l.group) || l.batch_sequence != null || l.before?.group != null
	);
	return { orderIds, productIds, needGroups };
}

/** Filters orders to sales orders and collects deduplicated warehouse IDs needed for floor lookups. */
export function planSalesFloorLookups<
	TOrder extends Pick<PricingOrderRow, 'id' | 'direction' | 'warehouse'>
>(
	orders: readonly TOrder[]
): {
	readonly salesOrders: readonly TOrder[];
	readonly warehouseIds: readonly Id<'warehouses'>[];
} {
	const salesOrders = orders.filter((order) => order.direction === 'sales');
	const warehouseIds = [...new Set(salesOrders.flatMap((order) => order.warehouse ?? []))];
	return { salesOrders, warehouseIds };
}

/** Builds per-sales-order pricing-floor lookup scopes from resolved warehouse region groups. */
export function buildFloorScopes(args: {
	readonly salesOrders: readonly Pick<
		PricingOrderRow,
		'id' | 'currency' | 'ordered_on' | 'warehouse'
	>[];
	readonly lines: readonly Pick<OrderLinePricingInput, 'order' | 'product'>[];
	readonly warehouseGroupById: ReadonlyMap<Id<'warehouses'>, string | null>;
}): readonly PricedFloorScope[] {
	return args.salesOrders.flatMap((order) => {
		const group = order.warehouse ? args.warehouseGroupById.get(order.warehouse) : undefined;
		return group
			? [
					{
						currency: order.currency,
						group_code: group,
						on: order.ordered_on,
						products: args.lines.filter((l) => l.order === order.id).map((l) => l.product)
					}
				]
			: [];
	});
}

export function evaluateOrderLineBatch(args: {
	readonly lines: readonly OrderLinePricingInput[];
	readonly isSystemActor: boolean;
	/** An archived order takes this write in (`classifyOrderLineActor`). */
	readonly passesArchive: boolean;
	readonly refuseBelow: boolean;
	readonly orderById: ReadonlyMap<Id<'orders'>, PricingOrderRow>;
	readonly productById: ReadonlyMap<Id<'products'>, PricingProductRow>;
	readonly groupById: ReadonlyMap<Id<'order_groups'>, PricingGroupRow>;
	readonly groupByOrderSeq: ReadonlyMap<string, PricingGroupRow>;
	readonly warehouseGroupById: ReadonlyMap<Id<'warehouses'>, string | null>;
	readonly floors: readonly Floor[];
}): { readonly ok: true; readonly rows: readonly PricedOrderLineRow[] } | OrderLinePricingRefusal {
	const out: PricedOrderLineRow[] = [];
	const groupOf = (warehouse: Id<'warehouses'> | null): string | null | undefined =>
		warehouse === null ? undefined : args.warehouseGroupById.get(warehouse);

	for (const {
		order: orderId,
		group: groupId,
		batch_sequence: batchSeq,
		product: productId,
		cells: input,
		before: old,
		source_entry_id: requestedEntry,
		held
	} of args.lines) {
		const order = args.orderById.get(orderId);
		const product = args.productById.get(productId);
		if (!order || (order.archived && !args.passesArchive))
			return { ok: false, key: 'errors.order_archived' };
		if (groupId !== null) {
			const group = args.groupById.get(groupId);
			if (!group || group.order !== orderId)
				return { ok: false, key: 'errors.group_order_mismatch', field: 'group' };
		} else if (batchSeq != null) {
			const matched = args.groupByOrderSeq.get(`${orderId}:${batchSeq}`);
			if (!matched) return { ok: false, key: 'errors.group_order_mismatch', field: 'group' };
		}
		if (!order.linked && order.source_order_key?.startsWith('kingdee:') && !args.isSystemActor)
			return { ok: false, key: 'errors.evidence_sealed' };
		if (!product || (!product.active && !args.isSystemActor))
			return { ok: false, key: 'errors.product_inactive' };
		if (product.source !== order.ledger)
			return { ok: false, key: 'errors.ledger_mismatch', field: 'product' };
		const source_entry_id =
			requestedEntry !== undefined ? requestedEntry : (old?.source_entry_id ?? null);
		if (source_entry_id !== (old?.source_entry_id ?? null) && !args.isSystemActor)
			return { ok: false, key: 'errors.evidence_sealed' };

		const quantity = input.quantity ?? old?.quantity;
		const unit_price = input.unit_price ?? old?.unit_price;
		const discount_pct = String(input.discount_pct ?? old?.discount_pct ?? '0');
		const tax_rate = input.tax_rate ?? old?.tax_rate ?? product.tax_rate;
		const changedProduct = old != null && product.id !== old.product;
		const unit = changedProduct ? product.unit : (old?.unit ?? product.unit);
		if (unit == null || unit.trim() === '')
			return { ok: false, key: 'errors.unit_mismatch', field: 'product' };
		if (tax_rate == null) return { ok: false, key: 'errors.percentage', field: 'tax_rate' };

		if (
			quantity == null ||
			(args.isSystemActor
				? cmpDecimal(parseDecimalUnsafe(quantity), DECIMAL_ZERO) < 0
				: cmpDecimal(parseDecimalUnsafe(quantity), DECIMAL_ZERO) <= 0)
		)
			return { ok: false, key: 'errors.quantity_positive', field: 'quantity' };

		if (
			!args.isSystemActor &&
			old &&
			LINE_NOTES.some((note) => input[note] !== undefined && input[note] !== old[note]) &&
			kingdeeEnded(order)
		)
			return { ok: false, key: 'errors.kingdee_ended' };

		if (
			!args.isSystemActor &&
			(!old ||
				LINE_CELLS.some((cell) => {
					const value = input[cell];
					return value != null && !sameDecimalText(value, old[cell]);
				}))
		) {
			if (kingdeeEnded(order)) return { ok: false, key: 'errors.kingdee_ended' };
			if (
				old &&
				!sameDecimalText(quantity, old.quantity) &&
				cmpDecimal(parseDecimalUnsafe(quantity), parseDecimalUnsafe(old.shipped_quantity ?? '0')) <
					0
			)
				return { ok: false, key: 'errors.quantity_shipped', field: 'quantity' };
		}

		if (unit_price == null || cmpDecimal(parseDecimalUnsafe(unit_price), DECIMAL_ZERO) < 0)
			return { ok: false, key: 'errors.price_required', field: 'unit_price' };

		const discountDec = parseDecimalUnsafe(discount_pct);
		const taxDec = parseDecimalUnsafe(tax_rate);
		if (
			cmpDecimal(discountDec, DECIMAL_ZERO) < 0 ||
			cmpDecimal(discountDec, HUNDRED) > 0 ||
			cmpDecimal(taxDec, DECIMAL_ZERO) < 0 ||
			cmpDecimal(taxDec, HUNDRED) > 0
		)
			return { ok: false, key: 'errors.percentage' };

		const floor = floorFor(
			order,
			groupOf(order.warehouse),
			{ product: product.id, quantity, unit },
			args.floors
		);
		const floor_net = floor ? floorNetInUnit(floor, unit) : null;
		if (floor && floor_net === null) return { ok: false, key: 'errors.unit_mismatch' };
		if (
			args.refuseBelow &&
			order.direction === 'sales' &&
			(floor_net === null ||
				quoteBelowFloor({ unit_price, discount_pct, tax_rate, floor_net }, order.tax_inclusive))
		)
			return {
				ok: false,
				key: floor_net === null ? 'errors.floor_missing' : 'errors.floor_below',
				field: 'unit_price'
			};

		const amounts = price(order, { quantity, unit_price, discount_pct, tax_rate });
		out.push({
			source_entry_id,
			quantity,
			unit_price,
			discount_pct,
			tax_rate,
			product_code: changedProduct
				? product.external_code
				: (old?.product_code ?? product.external_code),
			product_name: changedProduct ? product.name : (old?.product_name ?? product.name),
			product_spec: changedProduct ? product.spec : old ? old.product_spec : product.spec,
			unit,
			currency: amounts.currency,
			...(held ?? {
				net: amounts.net,
				tax: amounts.tax,
				total: amounts.total
			}),
			floor_net,
			floor_on: floor?.effective_on ?? null
		});
	}
	return { ok: true, rows: out };
}
