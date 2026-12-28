import { logisticsLine } from '../../../../lib/logistics.js';
import { lineDeletes } from '../../../../lib/order-review.js';
import { amount, lineFact, lineFacts, moved } from '../../../../lib/order-notices.js';
import {
	OrderNoticeService,
	ordersWithHeaderChangeAt,
	withOrderNotices,
	type DirectOrderEvent
} from '../../../../lib/services/order-notices.js';
import { kingdeeEnded } from '../../../../lib/order-state.js';
import { checkReserve, reservedGone, type Reserving } from '../../../../lib/reservation.js';
import { computeOpenQty, fixedQty3 } from '../../../../lib/quantities.js';
import {
	overSellingLimit,
	sellingLimitsRead,
	type Selling
} from '../../../../lib/selling-limit.js';
import {
	Decimal,
	type EffectCtx,
	type Id,
	model,
	PlainDate,
	type Row,
	type StoredRow,
	type WriteCtx
} from '@norbital-ai/fuselage';
import { BigDecimal, Effect } from 'effect';
import {
	floorFor,
	floorNetInUnit,
	price,
	quoteBelowFloor,
	scopedFloors
} from '../../../../lib/commercial.js';

const sameNumber = (left: string, right: string) =>
	BigDecimal.equals(BigDecimal.fromStringUnsafe(left), BigDecimal.fromStringUnsafe(right));
const cells = ['quantity', 'unit_price', 'discount_pct', 'tax_rate'] as const;
// what Kingdee takes on an order it has audited, as a note
const notes = ['packaging', 'purchase_order_no'] as const;
// what `priced` derives, from the Kingdee read's own amounts where it brings the line in
const derived = [
	'product_code',
	'product_name',
	'product_spec',
	'unit',
	'currency',
	'net',
	'tax',
	'total',
	'floor_net',
	'floor_on'
] as const;
/** An order whose lines Kingdee's read brings in within this time of it came in with them. */
const BROUGHT_IN_MS = 60 * 60 * 1000;
/** An order Kingdee dates earlier than this many days ago is one of its older ones, read for the first time: no news. */
const RECENT_DAYS = 7;
/** Notes what an edit did to orders' lines: a product, a quantity, a price or a note, and the batch they go with. */
const noteEdits = Effect.fnUntraced(function* (
	ctx: Pick<EffectCtx<'order_lines'>, 'query' | 'notify' | 'actor' | 'now'>,
	changes: readonly { readonly before: Row<'order_lines'>; readonly after: Row<'order_lines'> }[]
) {
	const orderIds = [...new Set(changes.map(({ after }) => after.order))];
	const batches = [
		...new Set(
			changes.flatMap(({ before, after }) =>
				before.group === after.group ? [] : [before.group ?? [], after.group ?? []].flat()
			)
		)
	];
	const { orders, order_groups } = yield* Effect.all(
		{
			orders:
				orderIds.length > 0
					? ctx.query.orders({
							name: 'row',
							where: { id: { in: orderIds } },
							limit: orderIds.length
						})
					: Effect.succeed({ rows: [] }),
			order_groups:
				batches.length > 0
					? ctx.query.order_groups({
							name: 'row',
							where: { id: { in: batches } },
							limit: batches.length
						})
					: Effect.succeed({ rows: [] })
		},
		{ concurrency: 'unbounded' }
	);
	const firstAt = changes[0]?.after.updated_at;
	const headerEdited =
		firstAt !== undefined
			? yield* ordersWithHeaderChangeAt(ctx, orders.rows, firstAt)
			: new Set<Id<'orders'>>();
	const dates = new Map(
		order_groups.rows.map(({ id, estimated_delivery_date }) => [id, estimated_delivery_date])
	);
	const events = changes.flatMap(({ before, after }): readonly DirectOrderEvent[] => {
		// Skip when edited inside a nested `orders.update` that also changed header terms (`orders.update.effect` merges it).
		if (headerEdited.has(after.order)) return [];
		const [was, is] = [before, after].map(({ group }) => (group ? dates.get(group) : undefined));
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
	yield* withOrderNotices(
		ctx,
		Effect.gen(function* () {
			const notices = yield* OrderNoticeService;
			yield* notices.notifyOrders(events);
		})
	);
});
/** One line to price: its order and product, the cells the writer sent, and the stored line an update changes. */
type Pricing = {
	readonly order: Id<'orders'>;
	readonly group: Id<'order_groups'> | null;
	readonly batch_sequence?: number | null;
	readonly product: Id<'products'>;
	readonly cells: { readonly [K in (typeof cells)[number]]?: string | null } & Partial<
		Pick<StoredRow<'order_lines'>, (typeof notes)[number]>
	>;
	readonly before: StoredRow<'order_lines'> | null;
	readonly source_entry_id?: string | null;
	/** Kingdee's amounts for a line its read brings in: they stand, whatever price they were computed from. */
	readonly held?: Amounts | undefined;
};
type Amounts = Pick<StoredRow<'order_lines'>, 'net' | 'tax' | 'total'>;
/** The amounts of a line the Kingdee read writes, which binds it to its entry. */
const heldBy = (
	ctx: WriteCtx<'order_lines'>,
	{
		source_entry_id,
		net,
		tax,
		total
	}: Partial<Amounts> & { readonly source_entry_id?: string | null }
): Amounts | undefined =>
	ctx.actor.kind === 'system' && source_entry_id && net != null && tax != null && total != null
		? { net, tax, total }
		: undefined;
/**
 * Prices every line against its draft order's currency, ledger and floor catalogue (one batch of reads for the whole act):
 * the catalogue fills a missing price and tax rate, and a line keeps the product facts it was created with.
 */
const priced = Effect.fnUntraced(function* (
	ctx: WriteCtx<'order_lines'>,
	lines: readonly Pricing[]
) {
	const productIds = [...new Set(lines.flatMap((l) => (l.product ? [l.product] : [])))];
	const groupIds = [...new Set(lines.flatMap((l) => (l.group ? [l.group] : [])))];
	// an order or group created with its lines in the same act is read as the act leaves it
	const ids = [...new Set(lines.flatMap((l) => (l.order ? [l.order] : [])))];
	const {
		orders: { rows: orders },
		products,
		commercial_settings: settings,
		selling_limits
	} = yield* Effect.all(
		{
			orders: ctx.query.orders({
				name: 'row',
				where: { id: { in: ids } },
				as_of: 'write',
				limit: Math.max(1, ids.length)
			}),
			products: ctx.query.products({
				name: 'row',
				where: { id: { in: productIds } },
				limit: Math.max(1, productIds.length)
			}),
			commercial_settings: ctx.query.commercial_settings({
				name: 'default',
				where: { code: { eq: 'default' } },
				limit: 1
			}),
			selling_limits: ctx.query.selling_limits(sellingLimitsRead)
		},
		{ concurrency: 'unbounded' }
	);
	const needGroups =
		groupIds.length > 0 || lines.some((l) => l.batch_sequence != null || l.before?.group != null);
	const groups = needGroups
		? (yield* ctx.query.order_groups({
				name: 'row',
				where: { order: { in: ids } },
				as_of: 'write',
				limit: 10_000
			})).rows
		: [];
	const groupById = new Map(groups.map((g) => [g.id, g]));
	const groupByOrderSeq = new Map(groups.map((g) => [`${g.order}:${g.sequence}`, g]));
	const orderById = new Map(orders.map((o) => [o.id, o]));
	// the Kingdee read brings lines in as Kingdee holds them
	const refuseBelow = settings.rows[0]?.floor_rule === 'refuse' && ctx.actor.kind !== 'system';
	// a sales order's lines are priced against the floors of its warehouse's region
	const sales = orders.filter((order) => order.direction === 'sales');
	const warehouseIds = [...new Set(sales.flatMap((order) => order.warehouse ?? []))];
	const warehouses = warehouseIds.length
		? yield* ctx.query.warehouses({
				name: 'row',
				where: { id: { in: warehouseIds } },
				limit: warehouseIds.length
			})
		: { rows: [] };
	const groupOf = (warehouse: Id<'warehouses'> | null) =>
		warehouses.rows.find((v) => v.id === warehouse)?.group_code;
	const floors = yield* scopedFloors(
		ctx,
		sales.flatMap((order) => {
			const group = groupOf(order.warehouse);
			return group
				? [
						{
							currency: order.currency,
							group_code: group,
							on: order.ordered_on,
							products: lines.filter((l) => l.order === order.id).map((l) => l.product)
						}
					]
				: [];
		})
	);
	const out: Pick<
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
	>[] = [];
	for (const {
		order: orderId,
		group: groupId,
		batch_sequence: batchSeq,
		product: productId,
		cells: input,
		before: old,
		source_entry_id: requestedEntry,
		held
	} of lines) {
		const order = orderById.get(orderId);
		const product = products.rows.find((p) => p.id === productId);
		if (!order || order.archived) return yield* ctx.refuse('errors.order_archived');
		if (groupId !== null) {
			const group = groupById.get(groupId);
			if (!group || group.order !== orderId)
				return yield* ctx.refuse('errors.group_order_mismatch', { field: 'group' });
		} else if (batchSeq != null) {
			const matched = groupByOrderSeq.get(`${orderId}:${batchSeq}`);
			if (!matched) return yield* ctx.refuse('errors.group_order_mismatch', { field: 'group' });
		}
		if (
			!order.linked &&
			order.source_order_key?.startsWith('kingdee:') &&
			ctx.actor.kind !== 'system'
		)
			return yield* ctx.refuse('errors.evidence_sealed');
		if (!product || (!product.active && ctx.actor.kind !== 'system'))
			return yield* ctx.refuse('errors.product_inactive');
		if (product.source !== order.ledger)
			return yield* ctx.refuse('errors.ledger_mismatch', { field: 'product' });
		const source_entry_id =
			requestedEntry !== undefined ? requestedEntry : (old?.source_entry_id ?? null);
		// only the Kingdee read binds a line to its SO entry
		if (source_entry_id !== (old?.source_entry_id ?? null) && ctx.actor.kind !== 'system')
			return yield* ctx.refuse('errors.evidence_sealed');
		const quantity = input.quantity ?? old?.quantity;
		const unit_price = input.unit_price ?? old?.unit_price;
		// the field's `default: 0` reaches the callback as a number, not its decimal text
		const discount_pct = String(input.discount_pct ?? old?.discount_pct ?? '0');
		const tax_rate = input.tax_rate ?? old?.tax_rate ?? product.tax_rate;
		const changedProduct = old != null && product.id !== old.product;
		const unit = changedProduct ? product.unit : (old?.unit ?? product.unit);
		if (unit == null || unit.trim() === '')
			return yield* ctx.refuse('errors.unit_mismatch', { field: 'product' });
		if (tax_rate == null) return yield* ctx.refuse('errors.percentage', { field: 'tax_rate' });
		if (
			quantity == null ||
			(ctx.actor.kind === 'system'
				? BigDecimal.isNegative(BigDecimal.fromStringUnsafe(quantity))
				: BigDecimal.isLessThanOrEqualTo(
						BigDecimal.fromStringUnsafe(quantity),
						BigDecimal.fromBigInt(0n)
					))
		)
			return yield* ctx.refuse('errors.quantity_positive', { field: 'quantity' });
		// Kingdee refuses these when the line reaches it
		if (
			ctx.actor.kind !== 'system' &&
			old &&
			notes.some((note) => input[note] !== undefined && input[note] !== old[note]) &&
			kingdeeEnded(order)
		)
			return yield* ctx.refuse('errors.kingdee_ended');
		if (
			ctx.actor.kind !== 'system' &&
			(!old ||
				cells.some((cell) => {
					const value = input[cell];
					return value != null && !sameNumber(value, old[cell]);
				}))
		) {
			if (kingdeeEnded(order)) return yield* ctx.refuse('errors.kingdee_ended');
			if (
				old &&
				!sameNumber(quantity, old.quantity) &&
				BigDecimal.isLessThan(
					BigDecimal.fromStringUnsafe(quantity),
					BigDecimal.fromStringUnsafe(old.shipped_quantity ?? '0')
				)
			)
				return yield* ctx.refuse('errors.quantity_shipped', { field: 'quantity' });
		}
		if (unit_price == null || BigDecimal.isNegative(BigDecimal.fromStringUnsafe(unit_price)))
			return yield* ctx.refuse('errors.price_required', { field: 'unit_price' });
		if (
			BigDecimal.isNegative(BigDecimal.fromStringUnsafe(discount_pct)) ||
			BigDecimal.isGreaterThan(
				BigDecimal.fromStringUnsafe(discount_pct),
				BigDecimal.fromBigInt(100n)
			) ||
			BigDecimal.isNegative(BigDecimal.fromStringUnsafe(tax_rate)) ||
			BigDecimal.isGreaterThan(BigDecimal.fromStringUnsafe(tax_rate), BigDecimal.fromBigInt(100n))
		)
			return yield* ctx.refuse('errors.percentage');
		const floor = floorFor(
			order,
			groupOf(order.warehouse),
			{ product: product.id, quantity, unit },
			floors
		);
		const floor_net = floor ? floorNetInUnit(floor, unit) : null;
		if (floor && floor_net === null) return yield* ctx.refuse('errors.unit_mismatch');
		if (
			refuseBelow &&
			order.direction === 'sales' &&
			(floor_net === null ||
				quoteBelowFloor({ unit_price, discount_pct, tax_rate, floor_net }, order.tax_inclusive))
		)
			return yield* ctx.refuse(floor_net === null ? 'errors.floor_missing' : 'errors.floor_below', {
				field: 'unit_price'
			});
		const amounts = price(order, { quantity, unit_price, discount_pct, tax_rate });
		const money = (amount: BigDecimal.BigDecimal) => Decimal.text(amount, amount.scale);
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
				net: money(amounts.net),
				tax: money(amounts.tax),
				total: money(amounts.total)
			}),
			floor_net,
			floor_on: floor?.effective_on ?? null
		});
	}
	return { rows: out, orderById, groupById, groupByOrderSeq, limits: selling_limits.rows };
});

const ZERO = BigDecimal.fromBigInt(0n);
/** Never less than nothing, never more than is still to ship. */
const within = (value: BigDecimal.BigDecimal, open: BigDecimal.BigDecimal) =>
	BigDecimal.isNegative(value) ? ZERO : BigDecimal.isGreaterThan(value, open) ? open : value;
/**
 * What is reserved for a line once a write stands: what was asked, and never more than it still has to ship. A line
 * that wants less keeps no more than that.
 */
const reservedAfter = (
	after: Parameters<typeof computeOpenQty>[0] & { readonly reserved?: string | number | null }
) => within(BigDecimal.fromStringUnsafe(String(after.reserved ?? '0')), computeOpenQty(after));

/**
 * Why a person may not leave this reserved for a line, or `null`. Only sales reserve, and never more than is still to
 * ship. Nobody but the order's own salesperson lets go of what is reserved: a reservation is given, never taken.
 */
const reserveRefusal = (
	ctx: WriteCtx<'order_lines'>,
	order: Pick<StoredRow<'orders'>, 'direction' | 'owner' | 'kingdee'>,
	before: Pick<StoredRow<'order_lines'>, 'reserved'> | null,
	leaves: Parameters<typeof reservedAfter>[0],
	kept: BigDecimal.BigDecimal,
	checkOwner = true
) => {
	const asked = BigDecimal.fromStringUnsafe(String(leaves.reserved ?? '0'));
	const was = BigDecimal.fromStringUnsafe(before?.reserved ?? '0');
	if (BigDecimal.isGreaterThan(asked, kept)) return 'errors.reserve_above_open' as const;
	if (BigDecimal.isPositive(asked) && order.direction !== 'sales')
		return 'errors.reserve_sales_only' as const;
	if (BigDecimal.isGreaterThan(asked, was) && kingdeeEnded(order))
		return 'errors.kingdee_ended' as const;
	if (
		checkOwner &&
		BigDecimal.isLessThan(asked, was) &&
		!(ctx.actor.kind === 'member' && ctx.actor.id === order.owner)
	)
		return 'errors.reserve_owner_only' as const;
	return null;
};
export default model('order_lines', {
	description: 'models.order_lines.description',
	record_label: "record.order.number + ' · ' + record.product_name",
	fields: {
		order: { kind: 'ref', to: 'orders', inverse: 'lines', owned: true },
		group: {
			kind: 'ref',
			to: 'order_groups',
			inverse: 'lines',
			optional: true,
			on_delete: 'restrict'
		},
		batch_sequence: { kind: 'int', min: 1, optional: true, hidden: true },
		line_key: { kind: 'text', optional: true, hidden: true },
		product: { kind: 'ref', to: 'products' },
		source_entry_id: { kind: 'text', optional: true, hidden: true },
		product_code: {
			kind: 'text'
		},
		product_name: {
			kind: 'text'
		},
		product_spec: { kind: 'text', optional: true },
		unit: {
			kind: 'text'
		},
		currency: {
			kind: 'currency'
		},
		quantity: {
			kind: 'decimal',
			scale: 3,
			min: 0
		},
		shipped_quantity: {
			kind: 'decimal',
			scale: 3,
			optional: true
		},
		// A draft or an older mirror may have no reported quantity. Leave its balance
		// unknown until the feed reports it. A closed line has nothing left to deliver.
		remaining_quantity: {
			kind: 'decimal',
			scale: 3,
			computed:
				'coalesce(line_closed, false) || quantity <= shipped_quantity ? 0 : quantity - shipped_quantity'
		},
		// Non-null open demand/supply balance for all drafts and linked orders (0 when closed or over-shipped).
		open_qty: {
			kind: 'decimal',
			scale: 3,
			computed:
				'coalesce(line_closed, false) || quantity <= coalesce(shipped_quantity, 0) ? 0 : quantity - coalesce(shipped_quantity, 0)'
		},
		line_closed: {
			kind: 'bool',
			optional: true
		},
		// Goods in stock that are kept for this sales line, in the region its order ships from, in the line's own unit.
		// It counts while its batch is dated today or later; a DO audited for the line lowers it by what left.
		reserved: {
			kind: 'decimal',
			scale: 3,
			default: 0,
			min: 0
		},
		unit_price: {
			kind: 'money',
			currency: 'currency',
			scale: 4
		},
		discount_pct: {
			kind: 'decimal',
			scale: 2,
			default: 0,
			min: 0,
			max: 100
		},
		tax_rate: {
			kind: 'decimal',
			scale: 2,
			min: 0,
			max: 100
		},
		packaging: {
			kind: 'ref',
			to: 'packagings',
			optional: true,
			where: { active: { eq: true } }
		},
		// the purchase order that supplies a sales line (采购订单号)
		purchase_order_no: { kind: 'text', optional: true },
		net: {
			kind: 'money',
			currency: 'currency'
		},
		tax: {
			kind: 'money',
			currency: 'currency'
		},
		total: {
			kind: 'money',
			currency: 'currency'
		},
		floor_net: {
			kind: 'money',
			currency: 'currency',
			scale: 8,
			optional: true
		},
		floor_on: {
			kind: 'date',
			optional: true
		}
	},
	queries: {
		default: {
			fields: 'all',
			product: { fields: ['name', 'external_code', 'brand'] },
			order: {
				fields: [
					'number',
					'ledger',
					'direction',
					'currency',
					'party',
					'party_name',
					'owner',
					'owner_name',
					'linked',
					'warehouse',
					'archived',
					'voided',
					'active',
					'line_count',
					'open_line_count',
					'unreported_line_count',
					'kingdee',
					'ordered_on',
					'estimated_delivery_date',
					'trade'
				]
			},
			group: { fields: ['sequence', 'estimated_delivery_date'] }
		},
		row: { fields: 'all' },
		// what the trade report adds up: the goods and money of a line, and whose order it is of
		traded: {
			fields: ['product', 'product_name', 'product_spec', 'currency', 'unit', 'quantity', 'net'],
			order: {
				fields: [
					'direction',
					'linked',
					'voided',
					'ordered_on',
					'currency',
					'party',
					'party_name',
					'owner_name'
				],
				party: { fields: ['related_party'] }
			}
		},
		schedule: {
			fields: ['order', 'group', 'product', 'unit', 'open_qty', 'reserved', 'created_at'],
			order: {
				fields: [
					'number',
					'direction',
					'ledger',
					'warehouse',
					'linked',
					'active',
					'unaudited',
					'owner',
					'owner_name',
					'ordered_on',
					'estimated_delivery_date'
				]
			},
			group: { fields: ['sequence', 'estimated_delivery_date'] }
		},
		// whose brands an order holds: who in logistics handles it
		brands: { fields: ['order'], product: { fields: ['brand'] } },
		// the lines planned on days that have passed, and what came of each
		past: {
			fields: ['group', 'product', 'unit', 'quantity', 'shipped_quantity', 'line_closed'],
			order: {
				fields: [
					'number',
					'direction',
					'linked',
					'archived',
					'voided',
					'active',
					'owner_name',
					'estimated_delivery_date'
				]
			},
			group: { fields: ['sequence', 'estimated_delivery_date'] }
		},
		// what anyone planning stock is told of a line whose order they may not read, and only in sums: how much of a
		// product moves, which way, on which day, from which warehouse, how it stands, and the date on its order, which
		// decides who comes first on one day. No number, party, owner, price or term of its order. Its batch is named
		// only so that a line with none can be told apart
		flow: {
			fields: [
				'group',
				'product',
				'unit',
				'quantity',
				'shipped_quantity',
				'line_closed',
				'open_qty',
				'reserved'
			],
			order: {
				fields: [
					'direction',
					'warehouse',
					'linked',
					'unaudited',
					'active',
					'archived',
					'voided',
					'ordered_on',
					'estimated_delivery_date'
				]
			},
			group: { fields: ['estimated_delivery_date'] }
		},
		// a line alone, without its prices
		unpriced: { fields: logisticsLine },
		logistics: {
			fields: logisticsLine,
			product: { fields: ['name', 'external_code'] },
			order: {
				fields: [
					'number',
					'ledger',
					'direction',
					'linked',
					'archived',
					'voided',
					'active',
					'owner_name',
					'estimated_delivery_date'
				]
			},
			group: { fields: ['sequence', 'estimated_delivery_date'] }
		}
	},
	constraints: {
		unit_price_nonnegative: {
			check: {
				unit_price: {
					gte: '0'
				}
			}
		},
		natural_key: { unique: ['order', 'line_key'], import_key: true }
	},
	indexes: {
		search: { text: ['product', 'product_code'] },
		by_product: { on: ['product'] },
		by_balance: { on: ['remaining_quantity', 'order'] }
	},
	// a line created through its order's `'orders.lines'` layer runs this after the order's own `create.transform`
	create: {
		fields: [
			'order',
			'group',
			'batch_sequence',
			'line_key',
			'product',
			...cells,
			...notes,
			'shipped_quantity',
			'line_closed',
			'reserved',
			'source_entry_id',
			...derived
		],
		filled: { fields: ['unit_price', 'tax_rate', ...derived] },
		transform: function* (changes, ctx) {
			if (ctx.approving) {
				// what the held lines reserve must still fit in Kingdee's stock and Available in their regions
				yield* reservedGone(ctx, { lines: changes.map(({ after }) => after.id) });
				return changes.map(({ set }) => set);
			}
			const isSync = ctx.actor.kind === 'system' && 'sync' in ctx.actor.by;
			const isGiveAutomation =
				ctx.actor.kind === 'system' &&
				'automation' in ctx.actor.by &&
				ctx.actor.by.automation === 'give_reserved';
			if (
				ctx.actor.kind !== 'system' &&
				changes.some(({ set }) => set.shipped_quantity != null || set.line_closed != null)
			)
				return yield* ctx.refuse('errors.evidence_sealed');
			const {
				rows: computed,
				orderById,
				groupById,
				groupByOrderSeq,
				limits
			} = yield* priced(
				ctx,
				changes.map(({ after: row }) => ({
					order: row.order,
					group: row.group ?? null,
					batch_sequence: row.batch_sequence ?? null,
					product: row.product,
					cells: row,
					before: null,
					held: heldBy(ctx, row),
					...(row.source_entry_id !== undefined ? { source_entry_id: row.source_entry_id } : {})
				}))
			);

			const out = [];
			const reserving: Reserving[] = [];
			const selling: Selling[] = [];

			for (const [i, { set, after }] of changes.entries()) {
				const derivedRow = computed[i];
				if (!derivedRow) continue;
				const order = orderById.get(after.order);
				if (!order) return yield* ctx.refuse('errors.order_archived', { row: i });
				const resolvedGroup = after.group
					? groupById.get(after.group)
					: after.batch_sequence != null
						? groupByOrderSeq.get(`${after.order}:${after.batch_sequence}`)
						: undefined;
				const leaves = { ...after, quantity: derivedRow.quantity };
				const kept = reservedAfter(leaves);
				if (ctx.actor.kind !== 'system') {
					const refusal = reserveRefusal(ctx, order, null, leaves, kept);
					if (refusal) return yield* ctx.refuse(refusal, { row: i, field: 'reserved' });
				}
				if (order.direction === 'sales') {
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
						raised: BigDecimal.isPositive(kept)
					});
				}
				out.push({
					...set,
					...(resolvedGroup && !after.group ? { group: resolvedGroup.id } : {}),
					...(!isSync && set.batch_sequence !== undefined ? { batch_sequence: null } : {}),
					line_key: set.line_key ?? crypto.randomUUID(),
					// what Kingdee brings in reserves nothing, and a sync writes only its own fields
					...(isSync ? {} : { reserved: fixedQty3(kept) }),
					...derivedRow
				});
			}

			// what Kingdee brings in stands; a person reserves only what is Available in the order's region, and sells only
			// what the salesperson's team may still sell on the order's day
			if (ctx.actor.kind !== 'system') {
				yield* checkReserve(ctx, reserving);
				const over = yield* overSellingLimit(ctx, limits, selling);
				if (over)
					return yield* ctx.refuse('errors.selling_limit', {
						row: over.row,
						field: 'quantity',
						values: over.values
					});
			}
			return out;
		},
		effect: function* (changes, ctx) {
			const ids = [...new Set(changes.map(({ after }) => after.order))];
			const orders = yield* ctx.query.orders({
				name: 'row',
				where: { id: { in: ids } },
				limit: ids.length
			});
			const byId = new Map(orders.rows.map((order) => [order.id, order]));
			const isSync = ctx.actor.kind === 'system' && 'sync' in ctx.actor.by;
			const firstAt = changes[0]?.after.created_at;
			const headerEdited =
				!isSync && firstAt !== undefined
					? yield* ordersWithHeaderChangeAt(ctx, orders.rows, firstAt)
					: new Set<Id<'orders'>>();
			const events = changes.flatMap(({ after }): readonly DirectOrderEvent[] => {
				const order = byId.get(after.order);
				if (!order) return [];
				const age = Date.parse(after.created_at) - Date.parse(order.created_at);
				// the lines an order was created with are told with it; Kingdee's read brings an order's lines in after it
				if (age <= (isSync ? BROUGHT_IN_MS : 0))
					return isSync && PlainDate.diffDays(ctx.today, order.ordered_on) <= RECENT_DAYS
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
				// Skip when added inside a nested `orders.update` that also changed header terms (`orders.update.effect` merges it).
				if (headerEdited.has(after.order)) return [];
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
			yield* withOrderNotices(
				ctx,
				Effect.gen(function* () {
					const notices = yield* OrderNoticeService;
					yield* notices.notifyOrders(events);
				})
			);
		}
	},
	update: {
		fields: [
			'group',
			// a batch the same save adds, by its number: the line takes its id
			'batch_sequence',
			'product',
			...cells,
			...notes,
			'shipped_quantity',
			'line_closed',
			'reserved',
			'source_entry_id',
			...derived
		],
		transform: function* (changes, ctx) {
			if (ctx.approving) {
				// what the held lines reserve must still fit in Kingdee's stock and Available in their regions
				yield* reservedGone(ctx, { lines: changes.map(({ after }) => after.id) });
				return changes.map(({ set }) => set);
			}
			const isSync = ctx.actor.kind === 'system' && 'sync' in ctx.actor.by;
			const isGiveAutomation =
				ctx.actor.kind === 'system' &&
				'automation' in ctx.actor.by &&
				ctx.actor.by.automation === 'give_reserved';
			if (
				changes.some(
					({ before, set }) => set.product !== undefined && set.product !== before.product
				) &&
				ctx.actor.kind !== 'system'
			)
				return yield* ctx.refuse('errors.line_basis_locked', { field: 'product' });
			// what Kingdee shipped or closed is Kingdee's to say
			if (
				ctx.actor.kind !== 'system' &&
				changes.some(
					({ before, set }) =>
						(set.shipped_quantity !== undefined &&
							set.shipped_quantity !== before.shipped_quantity) ||
						(set.line_closed !== undefined && set.line_closed !== before.line_closed)
				)
			)
				return yield* ctx.refuse('errors.evidence_sealed');

			const {
				rows: computed,
				orderById,
				groupById,
				groupByOrderSeq,
				limits
			} = yield* priced(
				ctx,
				changes.map(({ before, set }) => ({
					order: before.order,
					group:
						set.batch_sequence != null ? null : set.group !== undefined ? set.group : before.group,
					batch_sequence: set.batch_sequence ?? null,
					product: set.product ?? before.product,
					cells: set,
					before,
					held: heldBy(ctx, set),
					...(set.source_entry_id !== undefined ? { source_entry_id: set.source_entry_id } : {})
				}))
			);

			const out = [];
			const reserving: Reserving[] = [];
			const selling: Selling[] = [];

			for (const [i, { before, set, after }] of changes.entries()) {
				const derivedRow = computed[i];
				if (!derivedRow) continue;
				const order = orderById.get(before.order);
				if (!order) return yield* ctx.refuse('errors.order_archived', { row: i });
				const added =
					set.batch_sequence != null
						? groupByOrderSeq.get(`${before.order}:${set.batch_sequence}`)
						: undefined;
				const batch = added ?? (after.group ? groupById.get(after.group) : undefined);
				const beforeBatch = before.group ? groupById.get(before.group) : undefined;
				const leaves = { ...after, quantity: derivedRow.quantity };
				const kept = reservedAfter(leaves);
				if ((ctx.actor.kind !== 'system' || isGiveAutomation) && set.reserved !== undefined) {
					const refusal = reserveRefusal(ctx, order, before, leaves, kept, !isGiveAutomation);
					if (refusal) return yield* ctx.refuse(refusal, { row: i, field: 'reserved' });
				}
				if (order.direction === 'sales') {
					const sale = { owner: order.owner, on: order.ordered_on, unit: derivedRow.unit };
					selling.push({
						...sale,
						row: i,
						line: before.id,
						quantity: derivedRow.quantity,
						was: { ...sale, quantity: before.quantity }
					});
					reserving.push({
						row: i,
						line: before.id,
						product: before.product,
						order: before.order,
						warehouse: order.warehouse,
						date: batch?.estimated_delivery_date ?? order.estimated_delivery_date ?? null,
						beforeDate:
							beforeBatch?.estimated_delivery_date ?? order.estimated_delivery_date ?? null,
						unit: derivedRow.unit,
						open: fixedQty3(computeOpenQty(leaves)),
						reserved: fixedQty3(kept),
						beforeReserved: before.reserved,
						raised: BigDecimal.isGreaterThan(kept, BigDecimal.fromStringUnsafe(before.reserved))
					});
				}
				out.push({
					...set,
					...(added ? { group: added.id } : {}),
					...(set.batch_sequence !== undefined ? { batch_sequence: null } : {}),
					// a sync writes only its own fields: what its read changes is followed by this model's effect
					...(!isSync &&
					(set.reserved !== undefined || !sameNumber(fixedQty3(kept), before.reserved))
						? { reserved: fixedQty3(kept) }
						: {}),
					...derivedRow
				});
			}

			if (ctx.actor.kind !== 'system' || isGiveAutomation) {
				yield* checkReserve(ctx, reserving);
			}
			if (ctx.actor.kind !== 'system') {
				const over = yield* overSellingLimit(ctx, limits, selling);
				if (over)
					return yield* ctx.refuse('errors.selling_limit', {
						row: over.row,
						field: 'quantity',
						values: over.values
					});
			}
			return out;
		},
		// What Kingdee did to a line is followed here, once its read has written it.
		effect: function* (changes, ctx) {
			yield* noteEdits(ctx, changes);
			if (ctx.actor.kind !== 'system') return;
			// goods that left on an audited DO come out of the line's reservation first, as Kingdee lowers its own lock;
			// a line that is closed, or wants less, keeps no more than it still has to ship
			const lowered = changes.flatMap(({ before, after }) => {
				const kept = BigDecimal.fromStringUnsafe(before.reserved);
				const left = BigDecimal.subtract(
					BigDecimal.fromStringUnsafe(after.shipped_quantity ?? '0'),
					BigDecimal.fromStringUnsafe(before.shipped_quantity ?? '0')
				);
				const rest = BigDecimal.isPositive(left) ? BigDecimal.subtract(kept, left) : kept;
				const most = within(rest, computeOpenQty(after));
				return BigDecimal.isLessThan(most, kept) ? [{ id: after.id, most }] : [];
			});
			if (lowered.length > 0) {
				const now = yield* ctx.query.order_lines({
					name: 'row',
					where: { id: { in: lowered.map(({ id }) => id) } },
					limit: lowered.length
				});
				// against what is reserved now, so a run that is tried again lowers nothing twice
				const updates = now.rows.flatMap(({ id, revision, reserved }) => {
					const most = lowered.find((line) => line.id === id)?.most;
					return most && BigDecimal.isGreaterThan(BigDecimal.fromStringUnsafe(reserved), most)
						? [{ target: { id, revision }, set: { reserved: fixedQty3(most) } }]
						: [];
				});
				if (updates.length > 0) yield* ctx.update.order_lines(updates);
			}
			// a DO for more than its order says: Kingdee allows it, so it is told once it is read
			const beyond = (line: Pick<StoredRow<'order_lines'>, 'quantity' | 'shipped_quantity'>) =>
				Number(line.shipped_quantity ?? 0) > Number(line.quantity);
			const over = changes.filter(({ before, after }) => beyond(after) && !beyond(before));
			if (over.length > 0) {
				yield* withOrderNotices(
					ctx,
					Effect.gen(function* () {
						const notices = yield* OrderNoticeService;
						yield* notices.notifyOrders(
							over.map(({ after }) => ({
								action: 'over_shipped' as const,
								order: after.order,
								facts: [
									`${after.product_name} ${amount(after.shipped_quantity ?? '0', after.unit)} > ${amount(after.quantity, after.unit)}`
								],
								dedupe: `over_shipped:${after.id}:${after.shipped_quantity ?? '0'}`
							}))
						);
					})
				);
			}
		}
	},
	delete: {
		transform: function* (changes, ctx) {
			yield* lineDeletes(
				changes.map(({ before }) => before),
				ctx
			);
		},
		effect: function* (changes, ctx) {
			const events = changes.map(({ before }): DirectOrderEvent => ({
				action: 'edited' as const,
				order: before.order,
				facts: [`− ${lineFact(before)}`],
				recordIds: [before.id, before.order],
				at: ctx.now
			}));
			yield* withOrderNotices(
				ctx,
				Effect.gen(function* () {
					const notices = yield* OrderNoticeService;
					yield* notices.notifyOrders(events);
				})
			);
		}
	}
});
