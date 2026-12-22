import { Effect } from 'effect';
import type {
	AutomationCtx,
	Clock,
	Id,
	PolicyCtx,
	PolicyName,
	Row,
	StoredRow,
	StoredTree,
	UpdateInput,
	WorkspaceQuery
} from '@norbital-ai/fuselage';
import { kingdeeEnded } from './order-state.js';
type Scope = Pick<Row<'orders'>, 'direction' | 'owner' | 'kingdee'>;
/** The writer's member id; a system or visitor writer owns no order. */
export const memberOf = (ctx: Pick<Clock, 'actor'>) =>
	ctx.actor.kind === 'member' ? ctx.actor.id : null;
const OWN_PROFILE = { user_id: { eq: { var: 'actor.id' } } } as const;
/** A member's own profile. Only profile administrators may change ERP identities, which grant order access. */
export const ownProfile = {
	read: { where: OWN_PROFILE, history: true },
	create: {
		fields: ['user_id', 'notes'],
		where: OWN_PROFILE,
		refuse: 'errors.profile_own_only'
	},
	update: {
		fields: ['notes'],
		where: OWN_PROFILE,
		refuse: 'errors.profile_own_only'
	}
} as const;
const LOCAL_CONTACT = { primary: { eq: false } } as const;
/** Contacts added here; the Kingdee contact changes in Kingdee, and only its sync writes it. */
export const localContacts = {
	create: { fields: ['party', 'name', 'email', 'phone'] },
	update: {
		fields: ['name', 'email', 'phone'],
		where: LOCAL_CONTACT,
		refuse: 'errors.kingdee_contact'
	},
	delete: { where: LOCAL_CONTACT, refuse: 'errors.kingdee_contact' }
} as const;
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
/**
 * Every line that counts toward stock, whoever may read its order, through the `flow` output: what the stock pages read
 * of it in sums alone, so that every figure adds up while the orders themselves stay with whoever may read them.
 */
export const flowing = {
	where: { order: { is: { archived: { eq: false }, voided: { eq: false } } } }
} as const;
/** A sales order (any owner). */
const anySales = (order: Scope) => order.direction === 'sales';
/** A purchasing order. */
export const purchasing = (order: Scope) => order.direction === 'purchasing';
/** An order a manager may write directly: any purchasing order, or a sales order the manager owns. */
export const managerWritableOrder = (ctx: Pick<Clock, 'actor'>) => (order: Scope) =>
	order.direction === 'purchasing' || ownSales(ctx)(order);
/** The orders a batch names, or `null` where one of them cannot be read (one read for the whole batch). */
const ordersOf = Effect.fnUntraced(function* (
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
	return orders.rows.length === unique.length ? orders.rows : null;
});
/** Whether every order the batch names is in `scope`. */
export const ordersIn = Effect.fnUntraced(function* (
	ctx: { readonly query: WorkspaceQuery['query'] },
	ids: readonly Id<'orders'>[],
	scope: (order: Scope) => boolean
) {
	const orders = yield* ordersOf(ctx, ids);
	return orders !== null && orders.every(scope);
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
export const ownOrGiven = Effect.fnUntraced(function* (
	ctx: { readonly query: WorkspaceQuery['query'] },
	changes: readonly LineChange[],
	own: (order: Scope) => boolean
) {
	const orders = yield* ordersOf(
		ctx,
		changes.map(({ before }) => before.order)
	);
	if (orders === null) return false;
	const mine = new Set(orders.filter(own).map((order) => order.id));
	const sales = new Set(orders.filter(anySales).map((order) => order.id));
	const gives = changes.some((change) => mine.has(change.before.order) && lowers(change));
	return changes.every(
		(change) =>
			mine.has(change.before.order) ||
			(gives && sales.has(change.before.order) && reservedOnly(change))
	);
});
/** Only a Release: the writer lets go of goods reserved for their own lines, which makes nobody short. */
export const releaseOnly = (changes: readonly LineChange[]) =>
	changes.every((change) => reservedOnly(change) && lowers(change));
/** Every approval in this workspace is a commercial manager's. */
export const review = Effect.fnUntraced(function* (
	ctx: Pick<PolicyCtx<'orders', 'update'>, 'approve'>
) {
	return ctx.approve({
		steps: [
			{ name: 'approvals.manager_review', policy: 'manager', no_approver: 'errors.no_approver' }
		]
	});
});
/** What a person may write on a credit release: its approval, and what is asked for with it. What a raise comes to is worked out. */
export const releaseFields = [
	'approval_status',
	'route',
	'reason',
	'ageing_note',
	'audit_asked_at'
] as const;
/**
 * A credit release is only ever approved, once, while its DO is blocked: the approval is what is reviewed. Asking Kingdee
 * again to audit one already approved decides nothing new.
 */
export const reviewRelease = Effect.fnUntraced(function* (
	changes: readonly {
		readonly before: Pick<StoredRow<'credit_releases'>, 'source_status' | 'approval_status'>;
		readonly after: Pick<StoredRow<'credit_releases'>, 'approval_status'>;
		readonly set: object;
	}[],
	ctx: PolicyCtx<'credit_releases', 'update'>
) {
	if (
		changes.every(
			({ before, set }) =>
				before.source_status === 'blocked' &&
				before.approval_status === 'approved' &&
				Object.keys(set).every((field) => field === 'audit_asked_at')
		)
	)
		return ctx.allow();
	const invalid = changes.findIndex(
		({ before, after }) =>
			before.source_status !== 'blocked' ||
			before.approval_status !== 'none' ||
			after.approval_status !== 'approved'
	);
	return invalid >= 0
		? yield* ctx.refuse('errors.credit_release_approval_only', { row: invalid })
		: yield* review(ctx);
});
/**
 * Whether a person may ask for a credit release, as the policies judge it: Finance and managers on any order, a
 * salesperson on their own. `reading` until the order says whose it is.
 */
export const releaseAsker = (
	{
		actor,
		policies
	}: { readonly actor: Clock['actor'] | null; readonly policies: readonly PolicyName[] },
	order: Scope | null | undefined
): 'may' | 'may_not' | 'reading' => {
	if (actor?.kind !== 'member') return 'may_not';
	if (actor.admin || policies.includes('finance') || policies.includes('manager')) return 'may';
	if (!policies.includes('sales')) return 'may_not';
	if (order === undefined) return 'reading';
	return order !== null && ownSales({ actor })(order) ? 'may' : 'may_not';
};
/** Only an unarchived unlinked order is deleted. */
export const unlinkedOrders = (orders: readonly Pick<Row<'orders'>, 'linked' | 'archived'>[]) =>
	orders.findIndex((order) => order.linked || order.archived);
/** A saved line's product is locked; only a new unsaved line may pick one. */
export const lineProductEditable = (mode: 'create' | 'edit' | 'view') => mode === 'create';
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
