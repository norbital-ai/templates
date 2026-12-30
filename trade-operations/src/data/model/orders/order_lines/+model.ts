import { logisticsLine } from '../../../../service/order_review/+service.js';
import { lineDeletes } from '../../../../service/order_review/io.js';
import { amount, lineFact, lineFacts, moved } from '../../../../service/order_notices/+service.js';
import {
	OrderNoticeService,
	ordersWithHeaderChangeAt,
	withOrderNotices,
	type DirectOrderEvent
} from '../../../../service/order_notices/io.js';
import { kingdeeEnded } from '../../../../service/order_state/+service.js';
import {
	checkReserve,
	overSellingLimit,
	reservedGone,
	type Reserving,
	type Selling
} from '../../../../service/reservation/io.js';
import { computeOpenQty, fixedQty3 } from '../../../../service/quantities/+service.js';
import { sellingLimitsRead } from '../../../../service/reservation/+service.js';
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
	evaluateOrderLineBatch,
	evaluateReserveRefusal,
	LINE_CELLS,
	LINE_NOTES,
	reservedAfter,
	sameDecimalText as sameNumber,
	within,
	type OrderLineAmounts,
	type OrderLinePricingInput,
	type OrderLinePricingRefusal
} from '../../../../service/order_pricing/+service.js';
import {
	parseKingdeePurchaseLinks,
	splitKingdeePurchaseRefs,
	syncPurchaseOrderNo,
	validatePurchaseLink
} from '../../../../service/purchase_link/+service.js';
import {
	DECIMAL_ZERO,
	cmpDecimal,
	parseDecimalUnsafe,
	subDecimal,
	type ScaledDecimal
} from '@norbital-ai/fuselage/pure';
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
type Pricing = OrderLinePricingInput;
type Amounts = OrderLineAmounts;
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
	const productById = new Map(products.rows.map((p) => [p.id, p]));
	const refuseBelow = settings.rows[0]?.floor_rule === 'refuse' && ctx.actor.kind !== 'system';
	const sales = orders.filter((order) => order.direction === 'sales');
	const warehouseIds = [...new Set(sales.flatMap((order) => order.warehouse ?? []))];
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
		sales.flatMap((order) => {
			const group = order.warehouse ? warehouseGroupById.get(order.warehouse) : undefined;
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
	entries: readonly {
		readonly row: number;
		readonly order: Pick<StoredRow<'orders'>, 'direction' | 'ledger'>;
		readonly product: Id<'products'>;
		readonly beforePo: Id<'orders'> | null;
		readonly afterPo: Id<'orders'> | null;
		readonly afterPoLine: Id<'order_lines'> | null;
		readonly beforeNo: string | null;
		readonly setNo: string | null | undefined;
	}[]
) {
	const poIds = [...new Set(entries.flatMap((e) => (e.afterPo ? [e.afterPo] : [])))];
	const poLineIds = [...new Set(entries.flatMap((e) => (e.afterPoLine ? [e.afterPoLine] : [])))];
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
	const poById = new Map(pos.rows.map((po) => [po.id, po]));
	const poLineById = new Map(poLines.rows.map((l) => [l.id, l]));
	const syncedNos = new Map<number, string | null>();
	for (const entry of entries) {
		const linkedPo = entry.afterPo ? poById.get(entry.afterPo) : undefined;
		const linkedPoLine = entry.afterPoLine ? poLineById.get(entry.afterPoLine) : undefined;
		const check = validatePurchaseLink({
			order: entry.order,
			lineProduct: entry.product,
			purchaseOrderId: entry.afterPo,
			purchaseOrderLineId: entry.afterPoLine,
			purchaseOrder: linkedPo,
			purchaseOrderLine: linkedPoLine
		});
		if (!check.ok) {
			return yield* ctx.refuse(check.key, { row: entry.row, field: check.field });
		}
		syncedNos.set(
			entry.row,
			syncPurchaseOrderNo({
				beforePurchaseOrder: entry.beforePo,
				afterPurchaseOrder: entry.afterPo,
				linkedPo,
				beforeNo: entry.beforeNo,
				setNo: entry.setNo
			})
		);
	}
	return syncedNos;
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
	const salesLines = lines.filter((l) => ordersById.get(l.order)?.direction === 'sales');
	if (salesLines.length === 0) return;
	const lineIds = salesLines.map((l) => l.id);
	const allTokens = [
		...new Set(salesLines.flatMap((l) => splitKingdeePurchaseRefs(l.purchase_order_no)))
	];
	const ledgers = [
		...new Set(
			salesLines.flatMap((l) => {
				const ledger = ordersById.get(l.order)?.ledger;
				return ledger ? [ledger] : [];
			})
		)
	];
	const { existing, matchedPos } = yield* Effect.all(
		{
			existing: ctx.query.order_line_purchase_links({
				name: 'row',
				where: { sales_line: { in: lineIds } },
				limit: Math.max(100, lineIds.length * 20)
			}),
			matchedPos:
				allTokens.length > 0 && ledgers.length > 0
					? ctx.query.orders({
							name: 'row',
							where: {
								ledger: { in: ledgers },
								direction: { eq: 'purchasing' },
								archived: { eq: false },
								or: allTokens.flatMap((ref) => [
									{ kingdee: { contains: { reference: ref } } },
									{ number: { eq: ref } }
								])
							},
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
	const linesByPo = Map.groupBy(poLines, (l) => l.order);
	const candidatesByLedger = Map.groupBy(matchedPos.rows, (po) => po.ledger);
	const existingByLine = Map.groupBy(existing.rows, (row) => row.sales_line);

	const toDelete: {
		readonly target: { readonly id: Id<'order_line_purchase_links'>; readonly revision: number };
	}[] = [];
	const toCreate: {
		readonly sales_line: Id<'order_lines'>;
		readonly purchase_order: Id<'orders'> | null;
		readonly purchase_order_line: Id<'order_lines'> | null;
		readonly external_po_no: string | null;
	}[] = [];

	const linkKey = (entry: {
		readonly purchase_order: Id<'orders'> | null;
		readonly purchase_order_line: Id<'order_lines'> | null;
		readonly external_po_no: string | null;
	}) =>
		`${entry.purchase_order ?? ''}|${entry.purchase_order_line ?? ''}|${entry.external_po_no ?? ''}`;

	for (const line of salesLines) {
		const order = ordersById.get(line.order);
		if (!order) continue;
		const candidates = (candidatesByLedger.get(order.ledger) ?? []).map((po) => ({
			id: po.id,
			number: po.number,
			kingdee: po.kingdee,
			lines: (linesByPo.get(po.id) ?? []).map((l) => ({ id: l.id, product: l.product }))
		}));
		const desired = parseKingdeePurchaseLinks({
			purchaseOrderNo: line.purchase_order_no,
			product: line.product,
			purchaseOrders: candidates
		});
		const current = existingByLine.get(line.id) ?? [];
		const desiredKeys = new Set(desired.map(linkKey));
		const currentKeys = new Set(current.map(linkKey));
		for (const row of current) {
			if (!desiredKeys.has(linkKey(row))) {
				toDelete.push({ target: { id: row.id, revision: row.revision } });
			}
		}
		for (const item of desired) {
			if (!currentKeys.has(linkKey(item))) {
				toCreate.push({
					sales_line: line.id,
					purchase_order: item.purchase_order,
					purchase_order_line: item.purchase_order_line,
					external_po_no: item.external_po_no
				});
			}
		}
	}
	if (toDelete.length > 0 || toCreate.length > 0) {
		yield* ctx.transaction([
			...(toDelete.length > 0 ? [ctx.delete.order_line_purchase_links(toDelete)] : []),
			...(toCreate.length > 0 ? [ctx.create.order_line_purchase_links(toCreate)] : [])
		]);
	}
});

const reserveRefusal = (
	ctx: WriteCtx<'order_lines'>,
	order: Pick<StoredRow<'orders'>, 'direction' | 'owner' | 'kingdee'>,
	before: Pick<StoredRow<'order_lines'>, 'reserved'> | null,
	leaves: Parameters<typeof reservedAfter>[0],
	kept: ScaledDecimal,
	checkOwner = true
) =>
	evaluateReserveRefusal({
		actorMemberId: ctx.actor.kind === 'member' ? ctx.actor.id : null,
		order,
		beforeReserved: before?.reserved ?? null,
		afterReserved: leaves.reserved,
		kept,
		checkOwner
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
			const isSync = ctx.actor.kind === 'system' && 'sync' in ctx.actor.by;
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

			const syncedPoNos =
				ctx.actor.kind !== 'system'
					? yield* resolvePurchaseLinks(
							ctx,
							changes.flatMap(({ set, after }, row) => {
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
							})
						)
					: new Map<number, string | null>();

			const out = [];
			const reserving: Reserving[] = [];
			const selling: Selling[] = [];

			for (const [i, { set, after }] of changes.entries()) {
				const derivedRow = computed[i];
				if (!derivedRow) continue;
				const order = orderById.get(after.order);
				if (!order) return yield* ctx.refuse('errors.order_archived', { row: i });
				if (
					ctx.actor.kind !== 'system' &&
					set.estimated_payment_date != null &&
					order.direction !== 'purchasing'
				) {
					return yield* ctx.refuse('errors.estimated_payment_purchasing_only', {
						row: i,
						field: 'estimated_payment_date'
					});
				}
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
						raised: cmpDecimal(kept, DECIMAL_ZERO) > 0
					});
				}
				const syncedNo = syncedPoNos.get(i);
				out.push({
					...set,
					...(syncedPoNos.has(i) ? { purchase_order_no: syncedNo ?? null } : {}),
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
		purchase_links: {
			fields: ['purchase_order', 'purchase_order_line', 'external_po_no', 'allocated_qty']
		},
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

			const syncedPoNos =
				ctx.actor.kind !== 'system'
					? yield* resolvePurchaseLinks(
							ctx,
							changes.flatMap(({ before, set, after }, row) => {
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
							})
						)
					: new Map<number, string | null>();

			const out = [];
			const reserving: Reserving[] = [];
			const selling: Selling[] = [];

			for (const [i, { before, set, after }] of changes.entries()) {
				const derivedRow = computed[i];
				if (!derivedRow) continue;
				const order = orderById.get(before.order);
				if (!order) return yield* ctx.refuse('errors.order_archived', { row: i });
				if (
					ctx.actor.kind !== 'system' &&
					set.estimated_payment_date != null &&
					order.direction !== 'purchasing'
				) {
					return yield* ctx.refuse('errors.estimated_payment_purchasing_only', {
						row: i,
						field: 'estimated_payment_date'
					});
				}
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
						raised: cmpDecimal(kept, parseDecimalUnsafe(before.reserved)) > 0
					});
				}
				const syncedNo = syncedPoNos.get(i);
				out.push({
					...set,
					...(syncedPoNos.has(i) ? { purchase_order_no: syncedNo ?? null } : {}),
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
			const isSync = 'sync' in ctx.actor.by;
			if (isSync) {
				const poNoChanged = changes
					.filter(
						({ before, after }) =>
							(before.purchase_order_no ?? null) !== (after.purchase_order_no ?? null)
					)
					.map(({ after }) => after);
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
			}
			// goods that left on an audited DO come out of the line's reservation first, as Kingdee lowers its own lock;
			// a line that is closed, or wants less, keeps no more than it still has to ship
			const lowered = changes.flatMap(({ before, after }) => {
				const kept = parseDecimalUnsafe(before.reserved);
				const left = subDecimal(
					parseDecimalUnsafe(after.shipped_quantity ?? '0'),
					parseDecimalUnsafe(before.shipped_quantity ?? '0')
				);
				const rest = cmpDecimal(left, DECIMAL_ZERO) > 0 ? subDecimal(kept, left) : kept;
				const most = within(rest, computeOpenQty(after));
				return cmpDecimal(most, kept) < 0 ? [{ id: after.id, most }] : [];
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
					return most && cmpDecimal(parseDecimalUnsafe(reserved), most) > 0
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
