import { Effect } from 'effect';
import { model, type EffectCtx, type Id, type Row, type WriteCtx } from '@norbital-ai/fuselage';
import {
	formatKingdeePurchaseLinks,
	validatePurchaseLink
} from '../../../../../service/purchase_link/+service.js';

const validateLinkBatch = Effect.fnUntraced(function* (
	ctx: WriteCtx<'order_line_purchase_links'>,
	entries: readonly {
		readonly row: number;
		readonly salesLineId: Id<'order_lines'>;
		readonly purchaseOrderId: Id<'orders'> | null;
		readonly purchaseOrderLineId: Id<'order_lines'> | null;
		readonly externalPoNo: string | null;
	}[]
) {
	const salesLineIds = [...new Set(entries.map((e) => e.salesLineId))];
	const poIds = [
		...new Set(entries.flatMap((e) => (e.purchaseOrderId ? [e.purchaseOrderId] : [])))
	];
	const poLineIds = [
		...new Set(entries.flatMap((e) => (e.purchaseOrderLineId ? [e.purchaseOrderLineId] : [])))
	];
	const { salesLines, pos, poLines } = yield* Effect.all(
		{
			salesLines:
				salesLineIds.length > 0
					? ctx.query.order_lines({
							name: 'row',
							where: { id: { in: salesLineIds } },
							as_of: 'write',
							limit: salesLineIds.length
						})
					: Effect.succeed({ rows: [] }),
			pos:
				poIds.length > 0
					? ctx.query.orders({
							name: 'row',
							where: { id: { in: poIds } },
							limit: poIds.length
						})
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
	const salesLineById = new Map(salesLines.rows.map((l) => [l.id, l]));
	const orderIds = [...new Set(salesLines.rows.map((l) => l.order))];
	const salesOrders =
		orderIds.length > 0
			? (yield* ctx.query.orders({
					name: 'row',
					where: { id: { in: orderIds } },
					as_of: 'write',
					limit: orderIds.length
				})).rows
			: [];
	const salesOrderById = new Map(salesOrders.map((o) => [o.id, o]));
	const poById = new Map(pos.rows.map((po) => [po.id, po]));
	const poLineById = new Map(poLines.rows.map((l) => [l.id, l]));

	for (const entry of entries) {
		const salesLine = salesLineById.get(entry.salesLineId);
		const salesOrder = salesLine ? salesOrderById.get(salesLine.order) : undefined;
		if (!salesLine || !salesOrder) {
			return yield* ctx.refuse('errors.order_archived', { row: entry.row });
		}
		if (salesOrder.direction !== 'sales') {
			return yield* ctx.refuse('errors.purchase_link_sales_only', {
				row: entry.row,
				field: 'purchase_order'
			});
		}
		const trimmedExt = entry.externalPoNo?.trim() || null;
		if (entry.purchaseOrderId === null && trimmedExt === null) {
			return yield* ctx.refuse('errors.purchase_link_required', {
				row: entry.row,
				field: 'purchase_order'
			});
		}
		const check = validatePurchaseLink({
			order: salesOrder,
			lineProduct: salesLine.product,
			purchaseOrderId: entry.purchaseOrderId,
			purchaseOrderLineId: entry.purchaseOrderLineId,
			purchaseOrder: entry.purchaseOrderId ? poById.get(entry.purchaseOrderId) : undefined,
			purchaseOrderLine: entry.purchaseOrderLineId
				? poLineById.get(entry.purchaseOrderLineId)
				: undefined
		});
		if (!check.ok) {
			return yield* ctx.refuse(check.key, { row: entry.row, field: check.field });
		}
	}
});

/** Synchronizes each parent sales line's `purchase_order_no` (for Kingdee `FEntrySelfS0173`) and primary PO ref. */
const syncParentSalesLines = Effect.fnUntraced(function* (
	ctx: Pick<EffectCtx<'order_line_purchase_links'>, 'actor' | 'query' | 'update'>,
	salesLineIds: readonly Id<'order_lines'>[]
) {
	if (ctx.actor.kind === 'system' && 'sync' in ctx.actor.by) return;
	const uniqueIds = [...new Set(salesLineIds)];
	if (uniqueIds.length === 0) return;
	const { lines, links } = yield* Effect.all(
		{
			lines: ctx.query.order_lines({
				name: 'row',
				where: { id: { in: uniqueIds } },
				limit: uniqueIds.length
			}),
			links: ctx.query.order_line_purchase_links({
				name: 'default',
				where: { sales_line: { in: uniqueIds } },
				order_by: { created_at: 'asc' },
				limit: Math.max(100, uniqueIds.length * 20)
			})
		},
		{ concurrency: 'unbounded' }
	);
	const linksByLine = Map.groupBy(links.rows, (row) => row.sales_line?.id ?? '');
	const updates = lines.rows.flatMap((line) => {
		const rowLinks = linksByLine.get(line.id) ?? [];
		const formattedNo = formatKingdeePurchaseLinks(
			rowLinks.map((link) => ({
				purchase_order: link.purchase_order,
				external_po_no: link.external_po_no
			}))
		);
		const firstLinked = rowLinks.find((link) => link.purchase_order !== null) ?? null;
		const primaryPo = firstLinked?.purchase_order?.id ?? null;
		const primaryPoLine = firstLinked?.purchase_order_line?.id ?? null;
		if (
			(line.purchase_order_no ?? null) === formattedNo &&
			(line.purchase_order ?? null) === primaryPo &&
			(line.purchase_order_line ?? null) === primaryPoLine
		) {
			return [];
		}
		return [
			{
				target: { id: line.id, revision: line.revision },
				set: {
					purchase_order: primaryPo,
					purchase_order_line: primaryPoLine,
					purchase_order_no: formattedNo
				}
			}
		];
	});
	if (updates.length > 0) {
		yield* ctx.update.order_lines(updates);
	}
});

export default model('order_line_purchase_links', {
	description: 'models.order_line_purchase_links.description',
	record_label: 'record.sales_line.product_name',
	fields: {
		sales_line: {
			kind: 'ref',
			to: 'order_lines',
			inverse: 'purchase_links',
			owned: true
		},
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
		external_po_no: {
			kind: 'text',
			optional: true
		},
		allocated_qty: {
			kind: 'decimal',
			scale: 3,
			min: 0,
			optional: true
		}
	},
	queries: {
		default: {
			fields: 'all',
			sales_line: { fields: ['order', 'product', 'unit', 'quantity', 'purchase_order_no'] },
			purchase_order: {
				fields: ['number', 'ordered_on', 'party_name', 'currency', 'kingdee'],
				lines: { fields: ['product', 'quantity', 'unit', 'unit_price', 'currency'] }
			},
			purchase_order_line: {
				fields: ['product', 'quantity', 'unit', 'unit_price', 'currency']
			}
		},
		row: { fields: 'all' }
	},
	indexes: {
		by_sales_line: { on: ['sales_line'] },
		by_purchase_order: { on: ['purchase_order'] }
	},
	create: {
		fields: [
			'sales_line',
			'purchase_order',
			'purchase_order_line',
			'external_po_no',
			'allocated_qty'
		],
		transform: function* (changes, ctx) {
			if (ctx.approving || (ctx.actor.kind === 'system' && 'sync' in ctx.actor.by)) {
				return changes.map(({ set }) => set);
			}
			yield* validateLinkBatch(
				ctx,
				changes.map(({ after }, row) => ({
					row,
					salesLineId: after.sales_line,
					purchaseOrderId: after.purchase_order ?? null,
					purchaseOrderLineId: after.purchase_order_line ?? null,
					externalPoNo: after.external_po_no ?? null
				}))
			);
			return changes.map(({ set }) => ({
				...set,
				...(set.external_po_no !== undefined
					? { external_po_no: set.external_po_no?.trim() || null }
					: {})
			}));
		},
		effect: function* (changes, ctx) {
			yield* syncParentSalesLines(
				ctx,
				changes.map(({ after }) => after.sales_line)
			);
		}
	},
	update: {
		fields: ['purchase_order', 'purchase_order_line', 'external_po_no', 'allocated_qty'],
		transform: function* (changes, ctx) {
			if (ctx.approving || (ctx.actor.kind === 'system' && 'sync' in ctx.actor.by)) {
				return changes.map(({ set }) => set);
			}
			yield* validateLinkBatch(
				ctx,
				changes.map(({ after }, row) => ({
					row,
					salesLineId: after.sales_line,
					purchaseOrderId: after.purchase_order ?? null,
					purchaseOrderLineId: after.purchase_order_line ?? null,
					externalPoNo: after.external_po_no ?? null
				}))
			);
			return changes.map(({ set }) => ({
				...set,
				...(set.external_po_no !== undefined
					? { external_po_no: set.external_po_no?.trim() || null }
					: {})
			}));
		},
		effect: function* (changes, ctx) {
			yield* syncParentSalesLines(
				ctx,
				changes.map(({ after }) => after.sales_line)
			);
		}
	},
	delete: {
		effect: function* (changes, ctx) {
			yield* syncParentSalesLines(
				ctx,
				changes.map(({ before }) => before.sales_line)
			);
		}
	}
});
