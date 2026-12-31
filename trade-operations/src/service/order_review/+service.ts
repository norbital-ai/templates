// Pure zero-runtime-dep order authorization predicates, logistics field projections, and brand handler routing service.
import { cmpDecimal, parseDecimalUnsafe, type Id } from '@norbital-ai/fuselage/pure';
import type { Clock, Row, StoredRow, UpdateInput } from '@norbital-ai/fuselage';
import { kingdeeEnded } from '../order_state/+service.js';
import { regionKeyOf } from '../quantities/+service.js';
import { evaluateTransferBalance, type TransferRefusalKey } from '../reservation/+service.js';

const activeOrderWhere = { order: { is: { active: { eq: true } } } } as const;
const readWithHistory = { read: { history: true } } as const;

/** Every order, partner, stock figure, invoice and payment in full, whoever owns it. Commission is pay, and is not here. */
export const everyRecord = {
	sys_integration: { read: { where: { integration: { eq: 'kingdee' } } } },
	sys_user: { read: true },
	source_stock_commitments: { read: true },
	source_purchase_orders: readWithHistory,
	document_templates: { read: { where: { status: { eq: 'published' } } } },
	transactions: readWithHistory,
	source_payments: readWithHistory,
	trade_lines: { read: true },
	account_entries: { read: true, queries: { unpaid: {} } },
	parties: readWithHistory,
	contacts: readWithHistory,
	settlements: { read: true },
	packagings: { read: true },
	logistics_carriers: { read: true },
	brands: { read: true },
	brand_assignments: { read: true },
	products: { read: true },
	warehouses: { read: true },
	stock_snapshots: { read: true },
	stock_balance_history: { read: true },
	credit_controls: { read: true },
	credit_snapshots: { read: true },
	credit_release_orders: { read: true },
	credit_releases: readWithHistory,
	commercial_settings: { read: true },
	selling_limits: { read: true },
	pricing_floors: readWithHistory,
	orders: readWithHistory,
	order_groups: {
		queries: {
			default: { history: true },
			schedule: { where: activeOrderWhere },
			logistics: {}
		}
	},
	order_lines: {
		queries: {
			default: { history: true },
			schedule: { where: activeOrderWhere },
			unbilled_orders: {},
			brands: {},
			traded: {},
			past: {},
			unpriced: {},
			logistics: {}
		}
	},
	order_line_purchase_links: readWithHistory,
	order_amendments: readWithHistory,
	order_files: readWithHistory,
	activities: readWithHistory
} as const;

export type OrderScopeRow = Pick<Row<'orders'>, 'direction' | 'owner' | 'kingdee'>;

/** The writer's member id; a system or visitor writer owns no order. */
export const memberOf = (ctx: Pick<Clock, 'actor'>): Id<'sys_user'> | null =>
	ctx.actor.kind === 'member' ? ctx.actor.id : null;

const OWN_PROFILE = { user_id: { eq: { var: 'actor.id' } } } as const;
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
export const ownSales = (ctx: Pick<Clock, 'actor'>) => (order: OrderScopeRow) =>
	order.direction === 'sales' &&
	order.owner === memberOf(ctx) &&
	(!order.kingdee || order.kingdee.owner_verified === true);

export const ownOrder = {
	direction: { eq: 'sales' },
	owner: { eq: { var: 'actor.id' } },
	or: [{ kingdee: { is_null: true } }, { kingdee: { contains: { owner_verified: true } } }]
} as const;

export const flowing = {
	where: { order: { is: { archived: { eq: false }, voided: { eq: false } } } }
} as const;

/** A purchasing order. */
export const purchasing = (order: OrderScopeRow) => order.direction === 'purchasing';

/** An order a manager may write directly: any purchasing order, or a sales order the manager owns. */
export const managerWritableOrder = (ctx: Pick<Clock, 'actor'>) => (order: OrderScopeRow) =>
	order.direction === 'purchasing' || ownSales(ctx)(order);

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

export type ReservedLineChange = {
	readonly before: Pick<StoredRow<'order_lines'>, 'order' | 'product' | 'unit' | 'reserved'>;
	readonly set: UpdateInput<'order_lines'>;
	readonly after: Pick<StoredRow<'order_lines'>, 'reserved'>;
};

/** Only a Release: the writer lets go of goods reserved for their own lines, which makes nobody short. */
export const releaseOnly = (changes: readonly ReservedLineChange[]) =>
	changes.every(
		({ before, set, after }) =>
			Object.keys(set).every((key) => key === 'reserved') &&
			cmpDecimal(parseDecimalUnsafe(after.reserved), parseDecimalUnsafe(before.reserved)) < 0
	);

export const releaseFields = [
	'approval_status',
	'route',
	'raise_to',
	'approved_fids',
	'reason',
	'audit_asked_at'
] as const;

export type ReleaseAskerRole = 'manager_or_finance' | 'sales' | 'other';

/**
 * Whether a person may ask for a credit release, as the policies judge it: Finance and managers on any release, a
 * salesperson when at least one affected DO belongs to their own sales order. `reading` until those orders load.
 */
export const releaseAsker = (
	role: ReleaseAskerRole,
	actor: Clock['actor'] | null,
	orders: readonly OrderScopeRow[] | undefined
): 'may' | 'may_not' | 'reading' => {
	if (actor?.kind !== 'member') return 'may_not';
	if (role === 'manager_or_finance') return 'may';
	if (role !== 'sales') return 'may_not';
	if (orders === undefined) return 'reading';
	return orders.some((order) => ownSales({ actor })(order)) ? 'may' : 'may_not';
};

/** Only an unarchived unlinked order is deleted. */
export const unlinkedOrders = (orders: readonly Pick<Row<'orders'>, 'linked' | 'archived'>[]) =>
	orders.findIndex((order) => order.linked || order.archived);

/** A saved line's product is locked; only a new unsaved line may pick one. */
export const lineProductEditable = (mode: 'create' | 'edit' | 'view') => mode === 'create';

// ── Logistics field sets & brand handler assignment (pure part of `logistics.ts`) ──

export const logisticsOrder = [
	'number',
	'direction',
	'party',
	'owner',
	'owner_name',
	'warehouse',
	'linked',
	'archived',
	'voided',
	'active',
	'open_line_count',
	'unreported_line_count',
	'line_count',
	'ordered_on',
	'estimated_delivery_date',
	'party_name',
	'party_order_no',
	'trade',
	'logistics_handler',
	'logistics_carrier',
	'logistics_fee',
	'other_freight',
	'kingdee'
] as const;
export const logisticsOrderGroup = [
	'order',
	'sequence',
	'estimated_delivery_date',
	'arrived_on'
] as const;
export const logisticsLine = [
	'order',
	'group',
	'product',
	'product_code',
	'product_name',
	'product_spec',
	'unit',
	'packaging',
	'purchase_order_no',
	'quantity',
	'shipped_quantity',
	'line_closed',
	'remaining_quantity',
	'open_qty',
	'reserved'
] as const;
export const logisticsDocument = [
	'order',
	'erp_id',
	'kind',
	'reference',
	'status',
	'issued_on',
	'items'
] as const;
export const logisticsCreditRelease = [
	'party',
	'source_status',
	'approval_status',
	'status',
	'deliveries',
	'delivery_count',
	'bill_numbers',
	'block_reasons',
	'route',
	'approved_fids',
	'released_by',
	'released_at',
	'observed_at'
] as const;
export const logisticsProduct = [
	'external_code',
	'source_number',
	'source',
	'name',
	'spec',
	'category',
	'producing_area',
	'brand',
	'brand_en',
	'unit',
	'active'
] as const;
export const logisticsParty = [
	'external_code',
	'source_number',
	'source',
	'name',
	'kind',
	'currency',
	'active',
	'address',
	'phone',
	'source_updated_at'
] as const;

export const logisticsAssignments = {
	name: 'default',
	where: {
		profile: {
			is: {
				user_id: {
					is: { active: { eq: true }, team: { is: { policies: { has: 'logistics' } } } }
				}
			}
		}
	},
	limit: 1000
} as const;

/** Who handles the brands given, whoever handles most of them first; `lead` is that person when no one else handles as many. */
export function brandHandlers(
	brands: readonly (Id<'brands'> | null)[],
	assignments: readonly {
		readonly brand: { readonly id: Id<'brands'> } | null;
		readonly profile: { readonly user_id: { readonly id: Id<'sys_user'> } | null } | null;
	}[]
): { readonly all: readonly Id<'sys_user'>[]; readonly lead: Id<'sys_user'> | null } {
	const handled = new Map<Id<'sys_user'>, number>();
	for (const brand of new Set(brands))
		for (const { brand: own, profile } of assignments)
			if (own && own.id === brand && profile?.user_id)
				handled.set(profile.user_id.id, (handled.get(profile.user_id.id) ?? 0) + 1);
	const [first, second, ...rest] = [...handled].sort(([, a], [, b]) => b - a);
	return {
		all: [first, second, ...rest].flatMap((entry) => (entry ? [entry[0]] : [])),
		lead: first && first[1] > (second?.[1] ?? 0) ? first[0] : null
	};
}

export const logisticsTeams = {
	name: 'default',
	where: { policies: { has: 'logistics' } }
} as const;

export const logisticsStaff = (
	users: readonly Pick<Row<'sys_user'>, 'id' | 'team' | 'active'>[],
	teams: readonly Pick<Row<'sys_team'>, 'id'>[],
	id: Id<'sys_user'>
) => users.some((u) => u.id === id && u.active && teams.some((team) => team.id === u.team));

// ── Pure policy & write-guard decision kernels (used by `./io.ts`) ──

export type AssessableOrder = OrderScopeRow & {
	readonly id: Id<'orders'>;
	readonly warehouse: Id<'warehouses'> | null;
};

export type LineUpdatePreflight =
	| { readonly kind: 'own' }
	| { readonly kind: 'outside' }
	| { readonly kind: 'check_transfer'; readonly warehouseIds: readonly Id<'warehouses'>[] };

export type LineTransferDecision =
	| { readonly kind: 'balanced' }
	| { readonly kind: 'invalid'; readonly key: TransferRefusalKey; readonly row: number };

const lowersReserved = ({ before, after }: ReservedLineChange) =>
	cmpDecimal(parseDecimalUnsafe(after.reserved), parseDecimalUnsafe(before.reserved)) < 0;
const raisesReserved = ({ before, after }: ReservedLineChange) =>
	cmpDecimal(parseDecimalUnsafe(after.reserved), parseDecimalUnsafe(before.reserved)) > 0;
const setsReservedOnly = ({ set }: ReservedLineChange) =>
	Object.keys(set).every((key) => key === 'reserved');

/** Classifies a batch of line updates before warehouse transfer-balance lookup. */
export function classifyLineUpdatePreflight(
	changes: readonly ReservedLineChange[],
	orders: readonly AssessableOrder[],
	own: (order: OrderScopeRow) => boolean
): LineUpdatePreflight {
	const mine = new Set(orders.filter(own).map((order) => order.id));
	const allMine = changes.every((change) => mine.has(change.before.order));
	const hasDrops = changes.some(lowersReserved);
	const hasRaises = changes.some(raisesReserved);

	if (!hasDrops || !hasRaises) return allMine ? { kind: 'own' } : { kind: 'outside' };
	if (changes.some((change) => lowersReserved(change) && !mine.has(change.before.order)))
		return { kind: 'outside' };
	if (!changes.every(setsReservedOnly)) return allMine ? { kind: 'own' } : { kind: 'outside' };
	if (!orders.every((order) => order.direction === 'sales'))
		return allMine ? { kind: 'own' } : { kind: 'outside' };

	return {
		kind: 'check_transfer',
		warehouseIds: [...new Set(orders.flatMap(({ warehouse }) => warehouse ?? []))]
	};
}

/** Evaluates whether a candidate reservation transfer batch is strictly balanced within each `(product, warehouse)`. */
export function classifyLineTransfer(
	changes: readonly ReservedLineChange[],
	orders: readonly Pick<AssessableOrder, 'id' | 'warehouse'>[],
	warehouses: readonly { readonly id: Id<'warehouses'>; readonly group_code?: string | null }[]
): LineTransferDecision {
	const orderById = new Map(orders.map((order) => [order.id, order]));
	const regionMap = new Map(warehouses.map((w) => [w.id, regionKeyOf(w)]));
	const balance = evaluateTransferBalance(
		changes.map(({ before, after }, row) => {
			const warehouse = orderById.get(before.order)?.warehouse ?? null;
			return {
				row,
				product: before.product,
				regionKey: warehouse ? (regionMap.get(warehouse) ?? null) : null,
				unit: before.unit,
				before: before.reserved,
				after: after.reserved
			};
		})
	);
	if (balance.kind === 'balanced') return { kind: 'balanced' };
	if (balance.kind === 'invalid') return balance;
	return { kind: 'invalid', key: 'errors.give_unbalanced', row: 0 };
}

export type ReleaseReviewDecision =
	| { readonly kind: 'allow' }
	| { readonly kind: 'approve' }
	| { readonly kind: 'refuse'; readonly row: number };

/** Decides whether a credit-release update is a permitted re-audit ask, requires approval, or must be refused. */
export function validateReleaseReview(
	changes: readonly {
		readonly before: Pick<StoredRow<'credit_releases'>, 'source_status' | 'approval_status'>;
		readonly after: Pick<StoredRow<'credit_releases'>, 'approval_status'>;
		readonly set: object;
	}[]
): ReleaseReviewDecision {
	if (
		changes.every(
			({ before, set }) =>
				before.source_status === 'blocked' &&
				before.approval_status === 'approved' &&
				Object.keys(set).every((field) => field === 'audit_asked_at')
		)
	)
		return { kind: 'allow' };
	const invalid = changes.findIndex(
		({ before, after }) =>
			before.source_status !== 'blocked' ||
			before.approval_status !== 'none' ||
			after.approval_status !== 'approved'
	);
	return invalid >= 0 ? { kind: 'refuse', row: invalid } : { kind: 'approve' };
}

export type LineDeleteFault =
	'errors.order_archived' | 'errors.kingdee_ended' | 'errors.line_shipped';

/** Validates whether deleting a batch of order lines is permitted against parent order state and shipped qty. */
export function validateLineDeletes(
	lines: readonly Pick<StoredRow<'order_lines'>, 'shipped_quantity'>[],
	orders: readonly {
		readonly archived: boolean;
		readonly kingdee: Pick<NonNullable<Row<'orders'>['kingdee']>, 'status' | 'closed'> | null;
	}[],
	isSync: boolean
): LineDeleteFault | null {
	if (orders.some((order) => order.archived)) return 'errors.order_archived';
	if (isSync) return null;
	if (orders.some(kingdeeEnded)) return 'errors.kingdee_ended';
	if (lines.some((line) => Number(line.shipped_quantity) > 0)) return 'errors.line_shipped';
	return null;
}
