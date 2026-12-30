import { logisticsLine } from '../../../../service/order_review/+service.js';
import { lineDeletes } from '../../../../service/order_review/io.js';
import { lineFact } from '../../../../service/order_notices/+service.js';
import {
	OrderNoticeService,
	ordersWithHeaderChangeAt,
	withOrderNotices,
	type DirectOrderEvent
} from '../../../../service/order_notices/io.js';
import {
	checkReserve,
	overSellingLimit,
	reservedGone
} from '../../../../service/reservation/io.js';
import { sellingLimitsRead } from '../../../../service/reservation/+service.js';
import {
	type EffectCtx,
	type Id,
	model,
	type Row,
	type StoredRow,
	type WriteCtx
} from '@norbital-ai/fuselage';
import { Effect } from 'effect';
import {
	buildFloorScopes,
	evaluateOrderLineBatch,
	LINE_CELLS,
	LINE_NOTES,
	planPricingLookups,
	planSalesFloorLookups,
	type OrderLinePricingInput,
	type OrderLinePricingRefusal
} from '../../../../service/order_pricing/+service.js';
import {
	collectLinePurchaseLinkLookupIds,
	diffSyncedPurchaseLinks,
	planSyncedPurchaseLinkQuery,
	resolveLinePurchaseLinksBatch,
	type LinePurchaseLinkEntry
} from '../../../../service/purchase_link/+service.js';
import {
	buildCreatePricingInputs,
	buildCreatePurchaseLinkEntries,
	buildLineCreateEvents,
	buildLineEditEvents,
	buildOverShippedEvents,
	buildUpdatePricingInputs,
	buildUpdatePurchaseLinkEntries,
	classifyOrderLineActor,
	collectLineEditNoticeTargets,
	computeLoweredReservationCaps,
	evaluateCreateOrderLines,
	evaluateUpdateOrderLines,
	planReservationLoweringUpdates,
	selectSyncedPurchaseOrderNoChanges,
	validateCreateOrderLinePreflight,
	validateUpdateOrderLinePreflight,
	type OrderLinePreflightRefusal,
	type OrderLineWriteRefusal
} from '../../../../service/order_lines/+service.js';
import { scopedFloors } from '../../../../service/commercial/io.js';

const cells = LINE_CELLS;
const notes = LINE_NOTES;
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

const refuseOrderLinePricing = (
	refusal: OrderLinePricingRefusal,
	ctx: Pick<WriteCtx<'order_lines'>, 'refuse'>
) => ctx.refuse(refusal.key, refusal.field === undefined ? undefined : { field: refusal.field });

const refuseOrderLinePreflight = (
	refusal: OrderLinePreflightRefusal,
	ctx: Pick<WriteCtx<'order_lines'>, 'refuse'>
) =>
	'field' in refusal ? ctx.refuse(refusal.key, { field: refusal.field }) : ctx.refuse(refusal.key);

const refuseOrderLineWrite = (
	refusal: OrderLineWriteRefusal,
	ctx: Pick<WriteCtx<'order_lines'>, 'refuse'>
) =>
	ctx.refuse(
		refusal.key,
		refusal.field === undefined ? { row: refusal.row } : { row: refusal.row, field: refusal.field }
	);

/** Notes what an edit did to orders' lines: a product, a quantity, a price or a note, and the batch they go with. */
const noteEdits = Effect.fnUntraced(function* (
	ctx: Pick<EffectCtx<'order_lines'>, 'query' | 'notify' | 'actor' | 'now'>,
	changes: readonly { readonly before: Row<'order_lines'>; readonly after: Row<'order_lines'> }[]
) {
	const { orderIds, groupIds } = collectLineEditNoticeTargets(changes);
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
				groupIds.length > 0
					? ctx.query.order_groups({
							name: 'row',
							where: { id: { in: groupIds } },
							limit: groupIds.length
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
	const groupDates = new Map(
		order_groups.rows.map(({ id, estimated_delivery_date }) => [id, estimated_delivery_date])
	);
	const events = buildLineEditEvents({ changes, groupDates, headerEdited });
	yield* withOrderNotices(
		ctx,
		Effect.gen(function* () {
			const notices = yield* OrderNoticeService;
			yield* notices.notifyOrders(events);
		})
	);
});
type Pricing = OrderLinePricingInput;
/**
 * Prices every line against its draft order's currency, ledger and floor catalogue (one batch of reads for the whole act):
 * the catalogue fills a missing price and tax rate, and a line keeps the product facts it was created with.
 */
const priced = Effect.fnUntraced(function* (
	ctx: WriteCtx<'order_lines'>,
	lines: readonly Pricing[]
) {
	const { orderIds: ids, productIds, needGroups } = planPricingLookups(lines);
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
	const productById = new Map(products.rows.map((p) => [p.id, p]));
	const refuseBelow = settings.rows[0]?.floor_rule === 'refuse' && ctx.actor.kind !== 'system';
	const { salesOrders, warehouseIds } = planSalesFloorLookups(orders);
	const warehouses = warehouseIds.length
		? yield* ctx.query.warehouses({
				name: 'row',
				where: { id: { in: warehouseIds } },
				limit: warehouseIds.length
			})
		: { rows: [] };
	const warehouseGroupById = new Map(warehouses.rows.map((w) => [w.id, w.group_code]));
	const floors = yield* scopedFloors(
		ctx,
		buildFloorScopes({ salesOrders, lines, warehouseGroupById })
	);
	const evaluated = evaluateOrderLineBatch({
		lines,
		isSystemActor: ctx.actor.kind === 'system',
		refuseBelow,
		orderById,
		productById,
		groupById,
		groupByOrderSeq,
		warehouseGroupById,
		floors
	});
	if (!evaluated.ok) return yield* refuseOrderLinePricing(evaluated, ctx);
	return {
		rows: evaluated.rows,
		orderById,
		groupById,
		groupByOrderSeq,
		limits: selling_limits.rows
	};
});

/** Validates relational SO -> PO links and derives synced Kingdee `purchase_order_no` for a write batch. */
const resolvePurchaseLinks = Effect.fnUntraced(function* (
	ctx: WriteCtx<'order_lines'>,
	entries: readonly LinePurchaseLinkEntry[]
) {
	const { poIds, poLineIds } = collectLinePurchaseLinkLookupIds(entries);
	const { pos, poLines } = yield* Effect.all(
		{
			pos:
				poIds.length > 0
					? ctx.query.orders({ name: 'row', where: { id: { in: poIds } }, limit: poIds.length })
					: Effect.succeed({ rows: [] }),
			poLines:
				poLineIds.length > 0
					? ctx.query.order_lines({
							name: 'row',
							where: { id: { in: poLineIds } },
							limit: poLineIds.length
						})
					: Effect.succeed({ rows: [] })
		},
		{ concurrency: 'unbounded' }
	);
	const resolved = resolveLinePurchaseLinksBatch({
		entries,
		purchaseOrders: pos.rows,
		purchaseOrderLines: poLines.rows
	});
	if (!resolved.ok) {
		return yield* ctx.refuse(resolved.key, { row: resolved.row, field: resolved.field });
	}
	return resolved.syncedNos;
});

/**
 * Reconciles `order_line_purchase_links` child rows for Kingdee-synced sales lines whenever `purchase_order_no`
 * (`SEOrderEntry.FEntrySelfS0173`) arrives or changes, supporting both single PO refs and `&`-joined 1:N PO refs.
 */
const reconcileSyncedPurchaseLinks = Effect.fnUntraced(function* (
	ctx: Pick<EffectCtx<'order_lines'>, 'query' | 'transaction' | 'create' | 'delete'>,
	lines: readonly Row<'order_lines'>[],
	ordersById: ReadonlyMap<Id<'orders'>, Pick<StoredRow<'orders'>, 'id' | 'direction' | 'ledger'>>
) {
	const plan = planSyncedPurchaseLinkQuery(lines, ordersById);
	if (!plan) return;
	const { existing, matchedPos } = yield* Effect.all(
		{
			existing: ctx.query.order_line_purchase_links({
				name: 'row',
				where: { sales_line: { in: plan.lineIds } },
				limit: plan.existingLimit
			}),
			matchedPos:
				plan.poWhere !== null
					? ctx.query.orders({
							name: 'row',
							where: plan.poWhere,
							limit: 500
						})
					: Effect.succeed({ rows: [] })
		},
		{ concurrency: 'unbounded' }
	);
	const poIds = matchedPos.rows.map((po) => po.id);
	const poLines =
		poIds.length > 0
			? (yield* ctx.query.order_lines({
					name: 'row',
					where: { order: { in: poIds } },
					limit: 2000
				})).rows
			: [];
	const { toDelete, toCreate } = diffSyncedPurchaseLinks({
		salesLines: plan.salesLines,
		ordersById,
		existingLinks: existing.rows,
		matchedPos: matchedPos.rows,
		poLines
	});
	const ops = [
		...(toDelete.length > 0 ? [ctx.delete.order_line_purchase_links(toDelete)] : []),
		...(toCreate.length > 0 ? [ctx.create.order_line_purchase_links(toCreate)] : [])
	];
	if (ops.length > 0) yield* ctx.transaction(ops);
});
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
		/** Planned payment date on a purchasing line for un-invoiced AP cashflow forecasting; workspace-local. */
		estimated_payment_date: {
			kind: 'date',
			optional: true
		},
		// optional relational link to the supplying purchase order (and specific PO line) for sales lines
		purchase_order: {
			kind: 'ref',
			to: 'orders',
			optional: true,
			where: { direction: { eq: 'purchasing' } },
			on_delete: 'set_null'
		},
		purchase_order_line: {
			kind: 'ref',
			to: 'order_lines',
			optional: true,
			on_delete: 'set_null'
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
			group: { fields: ['sequence', 'estimated_delivery_date'] },
			purchase_order: {
				fields: [
					'number',
					'ordered_on',
					'party_name',
					'party_order_no',
					'currency',
					'tax_inclusive',
					'kingdee'
				],
				payment_terms: { fields: ['name'] },
				lines: {
					fields: ['product', 'quantity', 'unit', 'unit_price', 'net', 'tax', 'total', 'currency']
				}
			},
			purchase_order_line: {
				fields: ['product', 'quantity', 'unit', 'unit_price', 'net', 'tax', 'total', 'currency']
			},
			purchase_links: {
				fields: ['id', 'purchase_order', 'purchase_order_line', 'external_po_no', 'allocated_qty'],
				purchase_order: {
					fields: ['number', 'ordered_on', 'party_name', 'currency', 'kingdee'],
					lines: { fields: ['product', 'quantity', 'unit', 'unit_price', 'currency'] }
				},
				purchase_order_line: {
					fields: ['product', 'quantity', 'unit', 'unit_price', 'currency']
				}
			}
		},
		row: { fields: 'all' },
		// Active purchasing lines for un-invoiced AP cashflow forecasting (strictly separate from posted Kingdee AP).
		planned_payables: {
			fields: [
				'order',
				'group',
				'product',
				'product_name',
				'unit',
				'currency',
				'quantity',
				'shipped_quantity',
				'line_closed',
				'open_qty',
				'total',
				'estimated_payment_date'
			],
			order: {
				fields: [
					'number',
					'direction',
					'ledger',
					'party',
					'party_name',
					'owner_name',
					'ordered_on',
					'estimated_delivery_date',
					'active',
					'archived',
					'voided',
					'kingdee'
				],
				party: { fields: ['related_party'] },
				ledger: { fields: ['name'] },
				payment_terms: { fields: ['name'] }
			},
			group: { fields: ['sequence', 'estimated_delivery_date'] }
		},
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
					'warehouse',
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
			product: {
				fields: ['name', 'external_code', 'category', 'brand_en'],
				brand: { fields: ['name'] }
			},
			packaging: { fields: ['name'] },
			order: {
				fields: [
					'number',
					'direction',
					'active',
					'party_name',
					'party_order_no',
					'owner_name',
					'ordered_on',
					'estimated_delivery_date',
					'trade',
					'logistics_fee',
					'other_freight'
				],
				warehouse: { fields: ['name'] },
				logistics_handler: { fields: ['name'] }
			},
			group: { fields: ['sequence', 'estimated_delivery_date', 'arrived_on'] }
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
		purchase_links: {
			fields: ['purchase_order', 'purchase_order_line', 'external_po_no', 'allocated_qty']
		},
		filled: { fields: ['unit_price', 'tax_rate', ...derived] },
		transform: function* (changes, ctx) {
			if (ctx.approving) {
				// what the held lines reserve must still fit in Kingdee's stock and Available in their regions
				yield* reservedGone(ctx, { lines: changes.map(({ after }) => after.id) });
				return changes.map(({ set }) => set);
			}
			const actor = classifyOrderLineActor(ctx.actor);
			const preflight = validateCreateOrderLinePreflight(changes, actor.isSystem);
			if (preflight) return yield* refuseOrderLinePreflight(preflight, ctx);
			const {
				rows: computed,
				orderById,
				groupById,
				groupByOrderSeq,
				limits
			} = yield* priced(ctx, buildCreatePricingInputs(changes, actor.isSystem));
			const syncedPoNos = yield* resolvePurchaseLinks(
				ctx,
				buildCreatePurchaseLinkEntries(changes, orderById, actor.isSystem)
			);
			const plan = evaluateCreateOrderLines({
				changes: changes.map(({ set, after }) => ({
					set,
					after,
					lineKey: set.line_key ?? crypto.randomUUID()
				})),
				computed,
				actor,
				orderById,
				groupById,
				groupByOrderSeq,
				syncedPoNos
			});
			if (!plan.ok) return yield* refuseOrderLineWrite(plan, ctx);
			// what Kingdee brings in stands; a person reserves only what is Available in the order's region, and sells only
			// what the salesperson's team may still sell on the order's day
			yield* checkReserve(ctx, plan.reserving);
			const over = yield* overSellingLimit(ctx, limits, plan.selling);
			if (over)
				return yield* ctx.refuse('errors.selling_limit', {
					row: over.row,
					field: 'quantity',
					values: over.values
				});
			return plan.sets;
		},
		effect: function* (changes, ctx) {
			const ids = [...new Set(changes.map(({ after }) => after.order))];
			const orders = yield* ctx.query.orders({
				name: 'row',
				where: { id: { in: ids } },
				limit: ids.length
			});
			const byId = new Map(orders.rows.map((order) => [order.id, order]));
			const { isSync } = classifyOrderLineActor(ctx.actor);
			if (isSync) {
				yield* reconcileSyncedPurchaseLinks(
					ctx,
					changes.filter(({ after }) => after.purchase_order_no?.trim()).map(({ after }) => after),
					byId
				);
			}
			const firstAt = changes[0]?.after.created_at;
			const headerEdited =
				!isSync && firstAt !== undefined
					? yield* ordersWithHeaderChangeAt(ctx, orders.rows, firstAt)
					: new Set<Id<'orders'>>();
			const events = buildLineCreateEvents({
				changes,
				ordersById: byId,
				isSync,
				today: ctx.today,
				headerEdited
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
		purchase_links: {
			fields: ['purchase_order', 'purchase_order_line', 'external_po_no', 'allocated_qty']
		},
		transform: function* (changes, ctx) {
			if (ctx.approving) {
				// what the held lines reserve must still fit in Kingdee's stock and Available in their regions
				yield* reservedGone(ctx, { lines: changes.map(({ after }) => after.id) });
				return changes.map(({ set }) => set);
			}
			const actor = classifyOrderLineActor(ctx.actor);
			const preflight = validateUpdateOrderLinePreflight(changes, actor.isSystem);
			if (preflight) return yield* refuseOrderLinePreflight(preflight, ctx);
			const {
				rows: computed,
				orderById,
				groupById,
				groupByOrderSeq,
				limits
			} = yield* priced(ctx, buildUpdatePricingInputs(changes, actor.isSystem));
			const syncedPoNos = yield* resolvePurchaseLinks(
				ctx,
				buildUpdatePurchaseLinkEntries(changes, orderById, actor.isSystem)
			);
			const plan = evaluateUpdateOrderLines({
				changes,
				computed,
				actor,
				orderById,
				groupById,
				groupByOrderSeq,
				syncedPoNos
			});
			if (!plan.ok) return yield* refuseOrderLineWrite(plan, ctx);
			yield* checkReserve(ctx, plan.reserving);
			const over = yield* overSellingLimit(ctx, limits, plan.selling);
			if (over)
				return yield* ctx.refuse('errors.selling_limit', {
					row: over.row,
					field: 'quantity',
					values: over.values
				});
			return plan.sets;
		},
		// What Kingdee did to a line is followed here, once its read has written it.
		effect: function* (changes, ctx) {
			yield* noteEdits(ctx, changes);
			const actor = classifyOrderLineActor(ctx.actor);
			if (!actor.isSystem) return;
			const poNoChanged = selectSyncedPurchaseOrderNoChanges(changes, actor.isSync);
			if (poNoChanged.length > 0) {
				const orderIds = [...new Set(poNoChanged.map((l) => l.order))];
				const orders = yield* ctx.query.orders({
					name: 'row',
					where: { id: { in: orderIds } },
					limit: orderIds.length
				});
				yield* reconcileSyncedPurchaseLinks(
					ctx,
					poNoChanged,
					new Map(orders.rows.map((o) => [o.id, o]))
				);
			}
			// goods that left on an audited DO come out of the line's reservation first, as Kingdee lowers its own lock;
			// a line that is closed, or wants less, keeps no more than it still has to ship
			const lowered = computeLoweredReservationCaps(changes);
			if (lowered.length > 0) {
				const now = yield* ctx.query.order_lines({
					name: 'row',
					where: { id: { in: lowered.map(({ id }) => id) } },
					limit: lowered.length
				});
				// against what is reserved now, so a run that is tried again lowers nothing twice
				const updates = planReservationLoweringUpdates(now.rows, lowered);
				if (updates.length > 0) yield* ctx.update.order_lines(updates);
			}
			// a DO for more than its order says: Kingdee allows it, so it is told once it is read
			const overEvents = buildOverShippedEvents(changes);
			if (overEvents.length > 0) {
				yield* withOrderNotices(
					ctx,
					Effect.gen(function* () {
						const notices = yield* OrderNoticeService;
						yield* notices.notifyOrders(overEvents);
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
