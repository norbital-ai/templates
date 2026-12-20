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
/** The same scope as a `where`, for the records under such an order. */
export const ownOrder = {
	direction: { eq: 'sales' },
	owner: { eq: { var: 'actor.id' } },
	or: [{ kingdee: { is_null: true } }, { kingdee: { contains: { owner_verified: true } } }]
} as const;
/** A sales order (any owner). */
const anySales = (order: Scope) => order.direction === 'sales';
/** A purchasing order. */
export const purchasing = (order: Scope) => order.direction === 'purchasing';
/** An order a manager may write directly: any purchasing order, or a sales order the manager owns. */
export const managerWritableOrder = (ctx: Pick<Clock, 'actor'>) => (order: Scope) =>
	order.direction === 'purchasing' || ownSales(ctx)(order);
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
	outside: 'errors.purchasing_scope' | 'errors.sales_scope' | 'errors.manager_own_so_only'
) {
	const away = changes.findIndex(({ before, after }) => !scope(before) || !scope(after));
	return away >= 0 ? yield* ctx.refuse(outside, { row: away }) : ctx.allow();
});
/** The orders a line batch names (one read). */
export const linesOrders = Effect.fnUntraced(function* (
	ctx: { readonly query: WorkspaceQuery['query'] },
	ids: readonly Id<'orders'>[]
) {
	const unique = [...new Set(ids)];
	const { orders } = yield* ctx.query({
		orders: {
			where: { id: { in: unique } },
			fields: ['direction', 'owner', 'kingdee'],
			limit: Math.max(1, unique.length)
		}
	});
	return orders.rows;
});
/** Pure link toggle (`linked: false -> true` with no other fields or nested line edits): links directly without approval. */
export const pureLinkUpdate = (
	changes: readonly {
		readonly before: Pick<StoredRow<'orders'>, 'linked'>;
		readonly set: UpdateInput<'orders'>;
	}[]
) =>
	changes.length > 0 &&
	changes.every(({ before, set }) => {
		const keys = Object.keys(set);
		return !before.linked && keys.length === 1 && keys[0] === 'linked' && set.linked === true;
	});
type LineChange = {
	readonly before: Pick<StoredRow<'order_lines'>, 'order' | 'reserved'>;
	readonly set: UpdateInput<'order_lines'>;
	readonly after: Pick<StoredRow<'order_lines'>, 'reserved'>;
};
const lowers = ({ before, after }: LineChange) => Number(after.reserved) < Number(before.reserved);
const reservedOnly = ({ set }: LineChange) => Object.keys(set).every((key) => key === 'reserved');
/**
 * Whether a line batch stays within the writer's own orders, but for a Give: goods the writer reserved go to a line of
 * another sales order, of which nothing else changes. The line model keeps the rest: only an order's own salesperson
 * lets go of what it reserves, and a region never holds more than it did unless that much is Available.
 */
export const ownOrGiven = (
	changes: readonly LineChange[],
	orders: readonly (Scope & { readonly id: Id<'orders'> })[],
	own: (order: Scope) => boolean
) => {
	const mine = new Set(orders.filter(own).map((order) => order.id));
	const sales = new Set(orders.filter(anySales).map((order) => order.id));
	const gives = changes.some((change) => mine.has(change.before.order) && lowers(change));
	return changes.every(
		(change) =>
			mine.has(change.before.order) ||
			(gives && sales.has(change.before.order) && reservedOnly(change))
	);
};
/** Only a Release: the writer lets go of goods reserved for their own lines, which makes nobody short. */
export const releaseOnly = (changes: readonly LineChange[]) =>
	changes.every((change) => reservedOnly(change) && lowers(change));
const stepNames = {
	crc: 'approvals.crc_review',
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
/** A credit release is only ever approved, once, while its order is blocked: the approval is what is reviewed. */
export const reviewRelease = Effect.fnUntraced(function* (
	changes: readonly {
		readonly before: Pick<StoredRow<'credit_releases'>, 'source_status' | 'approval_status'>;
		readonly after: Pick<StoredRow<'credit_releases'>, 'approval_status'>;
	}[],
	ctx: PolicyCtx<'credit_releases', 'update'>,
	...steps: Parameters<typeof review> extends readonly [unknown, ...infer Steps] ? Steps : never
) {
	const invalid = changes.findIndex(
		({ before, after }) =>
			before.source_status !== 'blocked' ||
			before.approval_status !== 'none' ||
			after.approval_status !== 'approved'
	);
	return invalid >= 0
		? yield* ctx.refuse('errors.credit_release_approval_only', { row: invalid })
		: yield* review(ctx, ...steps);
});
/** Only an unarchived unlinked order is deleted. */
export const unlinkedOrders = (orders: readonly Pick<Row<'orders'>, 'linked' | 'archived'>[]) =>
	orders.findIndex((order) => order.linked || order.archived);
/** Kingdee voided or closed the order: it takes no more changes. */
export const kingdeeEnded = (order: Pick<Row<'orders'>, 'kingdee'>) =>
	order.kingdee?.status === 'void' || order.kingdee?.closed === true;
/** Whole-order form lock message key when archiving or Kingdee closure ends editing. */
export const orderFormLock = (
	order: Pick<Row<'orders'>, 'archived' | 'kingdee'>
): 'component.order_archived' | 'errors.kingdee_ended' | null =>
	order.archived ? 'component.order_archived' : kingdeeEnded(order) ? 'errors.kingdee_ended' : null;
/** A saved line's product is locked; only a new unsaved line may pick one. */
export const lineProductEditable = (mode: 'create' | 'edit' | 'view') => mode === 'create';
/** An order's lines, prices and dates change until it is archived or Kingdee ends it. */
export const orderEditable = (order: Pick<Row<'orders'>, 'archived' | 'kingdee'>) =>
	orderFormLock(order) === null;
/** An unshipped line can be deleted on any active order that Kingdee has not ended. */
export const canDeleteOrderLine = (
	order: Pick<Row<'orders'>, 'archived' | 'kingdee'>,
	shippedQuantity: unknown
) => orderEditable(order) && !(Number(shippedQuantity ?? 0) > 0);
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
			fields: ['archived', 'kingdee'],
			limit: Math.max(1, ids.length)
		}
	});
	if (orders.rows.some((order) => order.archived))
		return yield* ctx.refuse('errors.order_archived');
	// the Kingdee read removes what Kingdee did
	if (ctx.actor.kind === 'system' && 'sync' in ctx.actor.by) return;
	if (orders.rows.some(kingdeeEnded)) return yield* ctx.refuse('errors.kingdee_ended');
	if (lines.some((line) => Number(line.shipped_quantity) > 0))
		return yield* ctx.refuse('errors.line_shipped');
});
