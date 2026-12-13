import { Effect } from 'effect';
import type {
	AutomationCtx,
	Clock,
	Id,
	PolicyCtx,
	Row,
	StoredRow,
	StoredTree,
	UpdateInput,
	WorkspaceQuery
} from '@norbital-ai/fuselage';
import { floorFor, floorNetInUnit, quoteBelowFloor, scopedFloors } from './commercial.js';
type Scope = Pick<Row<'orders'>, 'direction' | 'owner' | 'kingdee'>;
/** The writer's member id; a system or visitor writer owns no order. */
export const memberOf = (ctx: Pick<Clock, 'actor'>) =>
	ctx.actor.kind === 'member' ? ctx.actor.id : null;
/** Only profile administrators may change ERP identities, which grant order access. */
export const ownProfileFields = ['name', 'phone', 'notes'] as const;
/** A sales order the writer owns. */
export const ownSales = (ctx: Pick<Clock, 'actor'>) => (order: Scope) =>
	order.direction === 'sales' &&
	order.owner === memberOf(ctx) &&
	(!order.kingdee || order.kingdee.owner_verified === true);
/** A purchasing order. */
export const purchasing = (order: Scope) => order.direction === 'purchasing';
/** Whether every order the batch names is in `scope` (one read for the whole batch). */
export const ordersIn = Effect.fnUntraced(function* (
	ctx: { readonly query: WorkspaceQuery['query'] },
	ids: readonly Id<'orders'>[],
	scope: (order: Scope) => boolean
) {
	const unique = [...new Set(ids)];
	const { orders } = yield* ctx.query({
		orders: {
			where: { id: { in: unique } },
			fields: ['direction', 'owner', 'kingdee'],
			limit: Math.max(1, unique.length)
		}
	});
	return orders.rows.length === unique.length && orders.rows.every(scope);
});
type OrderChange = {
	readonly before: StoredTree<'orders', 'update'>;
	readonly after: Scope;
};
/** Each change stays in `scope` before and after it. */
export const scopedOrders = Effect.fnUntraced(function* (
	changes: readonly OrderChange[],
	ctx: PolicyCtx<'orders', 'update'>,
	scope: (order: Scope) => boolean,
	outside: 'errors.purchasing_scope' | 'errors.sales_scope'
) {
	const away = changes.findIndex(({ before, after }) => !scope(before) || !scope(after));
	return away >= 0 ? yield* ctx.refuse(outside, { row: away }) : ctx.allow();
});
type Basis = Pick<
	Row<'orders'>,
	'direction' | 'currency' | 'ordered_on' | 'tax_inclusive' | 'warehouse'
>;
/** A sales line as a write leaves it: blank price cells take the product's, as the line's own transform fills them. */
type FloorLine = {
	readonly order: Basis;
	readonly product: Id<'products'>;
	readonly quantity?: string | null | undefined;
	readonly unit_price?: string | null | undefined;
	readonly discount_pct?: string | null | undefined;
	readonly tax_rate?: string | null | undefined;
};
/**
 * Whether the commercial settings send a write to a commercial manager because a sales line in it is below its floor,
 * or has none (`floor_rule: 'approve'`). One batch of reads for the whole write.
 */
export const floorReview = Effect.fnUntraced(function* (
	ctx: { readonly query: WorkspaceQuery['query'] },
	lines: readonly FloorLine[]
) {
	const sales = lines.filter((line) => line.order.direction === 'sales');
	if (!sales.length) return false;
	const products = [...new Set(sales.map((line) => line.product))];
	const warehouseIds = [...new Set(sales.flatMap((line) => line.order.warehouse ?? []))];
	const {
		commercial_settings: settings,
		products: catalog,
		warehouses
	} = yield* ctx.query({
		commercial_settings: { where: { code: { eq: 'default' } }, fields: ['floor_rule'], limit: 1 },
		products: {
			where: { id: { in: products } },
			fields: ['unit', 'unit_price', 'tax_rate'],
			limit: products.length
		},
		warehouses: {
			where: { id: { in: warehouseIds } },
			fields: ['group_code'],
			limit: Math.max(1, warehouseIds.length)
		}
	});
	if (settings.rows[0]?.floor_rule !== 'approve') return false;
	const groupOf = (warehouse: Id<'warehouses'> | null) =>
		warehouses.rows.find((w) => w.id === warehouse)?.group_code;
	const floors = yield* scopedFloors(
		ctx,
		sales.flatMap((line) => {
			const group = groupOf(line.order.warehouse);
			return group
				? [
						{
							currency: line.order.currency,
							group_code: group,
							on: line.order.ordered_on,
							products: [line.product]
						}
					]
				: [];
		})
	);
	return sales.some((line) => {
		const product = catalog.rows.find((p) => p.id === line.product);
		const unit_price = line.unit_price ?? product?.unit_price;
		const tax_rate = line.tax_rate ?? product?.tax_rate;
		const lineUnit = product?.unit;
		if (line.quantity == null || unit_price == null || tax_rate == null) return false;
		const floor = floorFor(
			line.order,
			groupOf(line.order.warehouse),
			{ product: line.product, quantity: line.quantity, ...(lineUnit ? { unit: lineUnit } : {}) },
			floors
		);
		const floor_net =
			floor && lineUnit ? floorNetInUnit(floor, lineUnit) : (floor?.floor_net ?? null);
		return (
			!floor ||
			floor_net === null ||
			quoteBelowFloor(
				{
					unit_price,
					// the field's `default: 0` reaches policy callbacks as a number, not its decimal text
					discount_pct: String(line.discount_pct ?? '0'),
					tax_rate,
					floor_net
				},
				line.order.tax_inclusive
			)
		);
	});
});
/** The orders a line batch names, with the basis its lines are priced on (one read). */
export const linesOrders = Effect.fnUntraced(function* (
	ctx: { readonly query: WorkspaceQuery['query'] },
	ids: readonly Id<'orders'>[]
) {
	const unique = [...new Set(ids)];
	const { orders } = yield* ctx.query({
		orders: {
			where: { id: { in: unique } },
			fields: [
				'direction',
				'owner',
				'kingdee',
				'currency',
				'ordered_on',
				'tax_inclusive',
				'warehouse'
			],
			limit: Math.max(1, unique.length)
		}
	});
	return orders.rows;
});
const stepNames = {
	manager: 'approvals.manager_review',
	finance: 'approvals.finance_review'
} as const;
/** An approval held for the teams holding each policy, one step per policy in order: the commercial manager's review, Finance's sign-off, or both. */
export const review = Effect.fnUntraced(function* (
	ctx: Pick<PolicyCtx<'orders', 'update'>, 'approve'>,
	first: keyof typeof stepNames,
	...rest: readonly (keyof typeof stepNames)[]
) {
	const step = (policy: keyof typeof stepNames) => ({
		name: stepNames[policy],
		policy,
		no_approver: 'errors.no_approver' as const
	});
	return ctx.approve({ steps: [step(first), ...rest.map(step)] });
});
/** Only an unarchived draft order is deleted. */
export const draftOrders = (orders: readonly Pick<Row<'orders'>, 'status' | 'archived'>[]) =>
	orders.findIndex((order) => order.status !== 'draft' || order.archived);
/** Kingdee voided or closed the order: it takes no more changes. */
export const kingdeeEnded = (order: Pick<Row<'orders'>, 'kingdee'>) =>
	order.kingdee?.status === 'void' || order.kingdee?.closed === true;
/** Kingdee audited the PO: its lines change there alone. */
export const poAudited = (order: Pick<Row<'orders'>, 'direction' | 'kingdee'>) =>
	order.direction === 'purchasing' && order.kingdee?.status === 'issued';
/** Whole-order form lock message key when archiving or Kingdee closure ends editing. */
export const orderFormLock = (
	order: Pick<Row<'orders'>, 'archived' | 'kingdee'>
): 'component.order_archived' | 'errors.kingdee_ended' | null =>
	order.archived ? 'component.order_archived' : kingdeeEnded(order) ? 'errors.kingdee_ended' : null;
/** Standalone line form lock message key: archived, ended in Kingdee, or adding a line to an audited PO. */
export const orderLineFormLock = (
	order: Pick<Row<'orders'>, 'archived' | 'direction' | 'kingdee'>,
	mode: 'create' | 'edit' | 'view'
): 'component.order_archived' | 'errors.kingdee_ended' | 'errors.po_audited' | null =>
	orderFormLock(order) ?? (mode === 'create' && poAudited(order) ? 'errors.po_audited' : null);
/** A saved line's product is locked; only a new unsaved line may pick one. */
export const lineProductEditable = (mode: 'create' | 'edit' | 'view') => mode === 'create';
/** Line quantity, price, discount and tax are locked on archived, ended, or audited-PO orders. */
export const linePricingEditable = (
	order: Pick<Row<'orders'>, 'archived' | 'direction' | 'kingdee'>
) => !order.archived && !kingdeeEnded(order) && !poAudited(order);
/** Delivery date (`trade.shipment`) is locked on archived, ended, or confirmed audited-PO orders. */
export const orderShipmentEditable = (
	order: Pick<Row<'orders'>, 'archived' | 'status' | 'direction' | 'kingdee'>
) => !order.archived && !kingdeeEnded(order) && !(order.status === 'confirmed' && poAudited(order));
/** New lines cannot be added to archived, ended, or audited-PO orders. */
export const canAddOrderLines = (
	order: Pick<Row<'orders'>, 'archived' | 'direction' | 'kingdee'>
) => !order.archived && !kingdeeEnded(order) && !poAudited(order);
/** A line cannot be deleted on a linked SO, once shipped, or when its order is archived, ended, or an audited PO. */
export const canDeleteOrderLine = (
	order: Pick<Row<'orders'>, 'archived' | 'direction' | 'kingdee' | 'status'>,
	shippedQuantity: unknown
) =>
	!order.archived &&
	!kingdeeEnded(order) &&
	!poAudited(order) &&
	!(order.direction === 'sales' && (order.status === 'confirmed' || order.kingdee)) &&
	!(Number(shippedQuantity ?? 0) > 0);
/**
 * Lines leave only an unarchived order Kingdee has not ended, and one with goods shipped stays (one batch read).
 */
export const lineDeletes = Effect.fnUntraced(function* (
	lines: readonly Pick<StoredRow<'order_lines'>, 'order' | 'shipped_quantity'>[],
	ctx: {
		readonly query: WorkspaceQuery['query'];
	} & Pick<AutomationCtx, 'refuse'> &
		Pick<Clock, 'actor'>
) {
	const ids = [...new Set(lines.map((line) => line.order))];
	const { orders } = yield* ctx.query({
		orders: {
			where: { id: { in: ids } },
			fields: ['archived', 'status', 'direction', 'kingdee', 'reviewed'],
			limit: Math.max(1, ids.length)
		}
	});
	if (orders.rows.some((order) => order.archived))
		return yield* ctx.refuse('errors.order_archived');
	// the Kingdee read removes what Kingdee did
	if (ctx.actor.kind === 'system' && 'sync' in ctx.actor.by) return;
	if (orders.rows.some((o) => o.status === 'draft' && o.reviewed))
		return yield* ctx.refuse('errors.review_locked');
	if (orders.rows.some(kingdeeEnded)) return yield* ctx.refuse('errors.kingdee_ended');
	if (orders.rows.some(poAudited)) return yield* ctx.refuse('errors.po_audited');
	if (lines.some((line) => Number(line.shipped_quantity) > 0))
		return yield* ctx.refuse('errors.line_shipped');
	if (
		orders.rows.length !== ids.length ||
		orders.rows.some(
			(order) => order.direction === 'sales' && (order.status === 'confirmed' || order.kingdee)
		)
	)
		return yield* ctx.refuse('errors.linked_so_line');
});
const basis = ['warehouse', 'currency', 'tax_inclusive', 'ordered_on'] as const;
/**
 * The sales lines an order write leaves to price: lines it creates or changes through its own layer, and every stored
 * line when its pricing basis moves (one read).
 */
export const orderFloorLines = Effect.fnUntraced(function* (
	ctx: { readonly query: WorkspaceQuery['query'] },
	changes: readonly {
		readonly before: StoredTree<'orders', 'update'>;
		readonly set: UpdateInput<'orders'>;
		readonly after: Basis;
	}[]
) {
	const moved = changes
		.filter(({ before, after }) => basis.some((k) => after[k] !== before[k]))
		.map(({ before }) => before.id);
	const named = changes.flatMap(({ set }) => (set.lines?.update ?? []).map((u) => u.target.id));
	const stored =
		moved.length || named.length
			? (yield* ctx.query({
					order_lines: {
						where: { or: [{ order: { in: moved } }, { id: { in: named } }] },
						fields: ['order', 'product', 'quantity', 'unit_price', 'discount_pct', 'tax_rate']
					}
				})).order_lines.rows
			: [];
	return changes.flatMap(({ before, set, after }): FloorLine[] => {
		const updates = set.lines?.update ?? [];
		return [
			...(set.lines?.create ?? []).map((line) => ({ ...line, order: after })),
			...stored
				.filter((line) =>
					moved.includes(before.id)
						? line.order === before.id
						: updates.some((u) => u.target.id === line.id)
				)
				.map((line) => ({
					...line,
					...updates.find((u) => u.target.id === line.id)?.set,
					order: after
				}))
		];
	});
});
