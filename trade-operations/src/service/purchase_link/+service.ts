// Pure zero-runtime-dep Sales Order <-> Purchase Order 1:N line linking, Kingdee `FEntrySelfS0173` formatting/parsing, and display summarization service.
import type { Id, PlainDate } from '@norbital-ai/fuselage/pure';

/** Maximum character length of Kingdee `SEOrderEntry.FEntrySelfS0173` (`varchar(255)`). */
export const KINGDEE_PO_FIELD_MAX = 255;

export type PurchaseLinkOrderRow = {
	readonly id: Id<'orders'>;
	readonly direction: 'sales' | 'purchasing';
	readonly ledger: Id<'sys_integration'>;
	readonly archived: boolean;
	readonly number: string;
	readonly ordered_on: PlainDate;
	readonly currency: string;
	readonly kingdee?: { readonly reference: string } | null | undefined;
};

export type PurchaseLinkLineRow = {
	readonly id: Id<'order_lines'>;
	readonly order: Id<'orders'>;
	readonly product: Id<'products'>;
	readonly unit_price: string;
	readonly currency: string;
	readonly unit: string;
};

export type PurchaseLinkValidationResult =
	| { readonly ok: true }
	| {
			readonly ok: false;
			readonly key:
				| 'errors.purchase_link_sales_only'
				| 'errors.purchase_link_invalid'
				| 'errors.ledger_mismatch'
				| 'errors.purchase_link_line_mismatch';
			readonly field: 'purchase_order' | 'purchase_order_line';
	  };

/** Validates relational SO -> PO (and optional PO line) links on `order_lines` and `order_line_purchase_links` writes. */
export function validatePurchaseLink(args: {
	readonly order: {
		readonly direction: 'sales' | 'purchasing';
		readonly ledger: Id<'sys_integration'>;
	};
	readonly lineProduct: Id<'products'>;
	readonly purchaseOrderId: Id<'orders'> | null;
	readonly purchaseOrderLineId: Id<'order_lines'> | null;
	readonly purchaseOrder: PurchaseLinkOrderRow | undefined;
	readonly purchaseOrderLine: PurchaseLinkLineRow | undefined;
}): PurchaseLinkValidationResult {
	if (args.purchaseOrderId === null && args.purchaseOrderLineId === null) {
		return { ok: true };
	}
	if (args.order.direction !== 'sales') {
		return { ok: false, key: 'errors.purchase_link_sales_only', field: 'purchase_order' };
	}
	if (args.purchaseOrderLineId !== null && args.purchaseOrderId === null) {
		return { ok: false, key: 'errors.purchase_link_line_mismatch', field: 'purchase_order_line' };
	}
	if (args.purchaseOrderId !== null) {
		if (
			args.purchaseOrder === undefined ||
			args.purchaseOrder.direction !== 'purchasing' ||
			args.purchaseOrder.archived
		) {
			return { ok: false, key: 'errors.purchase_link_invalid', field: 'purchase_order' };
		}
		if (args.purchaseOrder.ledger !== args.order.ledger) {
			return { ok: false, key: 'errors.ledger_mismatch', field: 'purchase_order' };
		}
	}
	if (args.purchaseOrderLineId !== null) {
		if (
			args.purchaseOrderLine === undefined ||
			args.purchaseOrderLine.order !== args.purchaseOrderId ||
			args.purchaseOrderLine.product !== args.lineProduct
		) {
			return { ok: false, key: 'errors.purchase_link_line_mismatch', field: 'purchase_order_line' };
		}
	}
	return { ok: true };
}

/** Canonical display/Kingdee reference for a purchase order: Kingdee bill number when linked, else workspace order number. */
export function purchaseOrderRef(po: {
	readonly number: string;
	readonly kingdee?: { readonly reference?: string | null | undefined } | null | undefined;
}): string {
	const kd = po.kingdee?.reference?.trim();
	return kd && kd.length > 0 ? kd : po.number.trim();
}

export type FormatPurchaseLinkItem = {
	readonly purchase_order?:
		| {
				readonly number: string;
				readonly kingdee?: { readonly reference?: string | null | undefined } | null | undefined;
		  }
		| null
		| undefined;
	readonly external_po_no?: string | null | undefined;
};

/**
 * Formats 0..N linked POs on one sales line into Kingdee `SEOrderEntry.FEntrySelfS0173` (`varchar(255)`):
 * - 0 links -> `null`
 * - 1 link -> exact `FBillNo` (or `external_po_no`) for 100% legacy Kingdee exact-match report parity
 * - 2..N links -> deduplicated `&`-joined string (`PO1&PO2`), bounded strictly to <= 255 characters.
 */
export function formatKingdeePurchaseLinks(
	links: readonly FormatPurchaseLinkItem[]
): string | null {
	const refs: string[] = [];
	const seen = new Set<string>();
	for (const link of links) {
		const ref =
			link.purchase_order !== undefined && link.purchase_order !== null
				? purchaseOrderRef(link.purchase_order)
				: (link.external_po_no?.trim() ?? '');
		if (ref.length === 0 || seen.has(ref)) continue;
		seen.add(ref);
		refs.push(ref);
	}
	if (refs.length === 0) return null;
	if (refs.length === 1) {
		const single = refs[0] ?? '';
		return single.length > KINGDEE_PO_FIELD_MAX ? single.slice(0, KINGDEE_PO_FIELD_MAX) : single;
	}
	let out = '';
	for (const ref of refs) {
		const candidate = out.length === 0 ? ref : `${out}&${ref}`;
		if (candidate.length > KINGDEE_PO_FIELD_MAX) break;
		out = candidate;
	}
	return out.length > 0 ? out : (refs[0] ?? '').slice(0, KINGDEE_PO_FIELD_MAX);
}

/**
 * Keeps Kingdee text field `purchase_order_no` (`SEOrderEntry.FEntrySelfS0173`) in sync with relational `purchase_order`.
 * - Linking a PO fills `purchase_order_no` from the PO's reference unless the caller supplied a non-empty explicit string.
 * - Unlinking a PO clears `purchase_order_no` unless the caller supplied replacement external PO text.
 * - Editing without touching `purchase_order` preserves existing external PO text.
 */
export function syncPurchaseOrderNo(args: {
	readonly beforePurchaseOrder: Id<'orders'> | null;
	readonly afterPurchaseOrder: Id<'orders'> | null;
	readonly linkedPo:
		| {
				readonly number: string;
				readonly kingdee?: { readonly reference?: string | null | undefined } | null | undefined;
		  }
		| undefined;
	readonly beforeNo: string | null;
	readonly setNo: string | null | undefined;
}): string | null {
	const trimmedSet = args.setNo === undefined ? undefined : args.setNo?.trim() || null;
	if (args.afterPurchaseOrder !== null && args.linkedPo !== undefined) {
		if (trimmedSet !== undefined && trimmedSet !== null) return trimmedSet;
		return purchaseOrderRef(args.linkedPo);
	}
	if (trimmedSet !== undefined) return trimmedSet;
	if (args.beforePurchaseOrder !== null && args.afterPurchaseOrder === null) return null;
	return args.beforeNo?.trim() || null;
}

export type PurchaseLinkCandidateOrder = {
	readonly id: Id<'orders'>;
	readonly number: string;
	readonly kingdee?: { readonly reference?: string | null | undefined } | null | undefined;
	readonly lines: readonly { readonly id: Id<'order_lines'>; readonly product: Id<'products'> }[];
};

/**
 * Deterministically resolves a single Kingdee PO reference string to a unique mirrored PO
 * (and a unique matching PO line for the same product when unambiguous).
 */
export function matchKingdeePurchaseOrder(args: {
	readonly purchaseOrderNo: string | null | undefined;
	readonly product: Id<'products'>;
	readonly purchaseOrders: readonly PurchaseLinkCandidateOrder[];
}): {
	readonly purchase_order: Id<'orders'> | null;
	readonly purchase_order_line: Id<'order_lines'> | null;
} {
	const target = args.purchaseOrderNo?.trim();
	if (!target) return { purchase_order: null, purchase_order_line: null };
	const matchedOrders = args.purchaseOrders.filter(
		(po) => po.kingdee?.reference?.trim() === target || po.number.trim() === target
	);
	if (matchedOrders.length !== 1) return { purchase_order: null, purchase_order_line: null };
	const po = matchedOrders[0];
	if (po === undefined) return { purchase_order: null, purchase_order_line: null };
	const matchingLines = po.lines.filter((line) => line.product === args.product);
	return {
		purchase_order: po.id,
		purchase_order_line: matchingLines.length === 1 ? (matchingLines[0]?.id ?? null) : null
	};
}

export type ParsedKingdeePurchaseLink = {
	readonly token: string;
	readonly purchase_order: Id<'orders'> | null;
	readonly purchase_order_line: Id<'order_lines'> | null;
	readonly external_po_no: string | null;
};

const PO_DELIMITER = /[&+,，;、]+/;

/** Splits a Kingdee `SEOrderEntry.FEntrySelfS0173` string into trimmed, deduplicated PO tokens. */
export function splitKingdeePurchaseRefs(raw: string | null | undefined): readonly string[] {
	if (!raw) return [];
	const out: string[] = [];
	const seen = new Set<string>();
	for (const part of raw.split(PO_DELIMITER)) {
		const trimmed = part.trim();
		if (trimmed.length === 0 || seen.has(trimmed)) continue;
		seen.add(trimmed);
		out.push(trimmed);
	}
	return out;
}

/**
 * Parses a Kingdee `SEOrderEntry.FEntrySelfS0173` string (1 or N PO refs joined by `&`, `+`, `,`, `，`, `;`, `、`)
 * into relational `order_line_purchase_links` entries, preserving unresolved tokens as `external_po_no`.
 */
export function parseKingdeePurchaseLinks(args: {
	readonly purchaseOrderNo: string | null | undefined;
	readonly product: Id<'products'>;
	readonly purchaseOrders: readonly PurchaseLinkCandidateOrder[];
}): readonly ParsedKingdeePurchaseLink[] {
	const tokens = splitKingdeePurchaseRefs(args.purchaseOrderNo);
	return tokens.map((token) => {
		const matched = matchKingdeePurchaseOrder({
			purchaseOrderNo: token,
			product: args.product,
			purchaseOrders: args.purchaseOrders
		});
		return {
			token,
			purchase_order: matched.purchase_order,
			purchase_order_line: matched.purchase_order_line,
			external_po_no: matched.purchase_order === null ? token : null
		};
	});
}

export type PurchaseLinkSourceLine = {
	readonly id?: Id<'order_lines'> | undefined;
	readonly product: Id<'products'>;
	readonly unit_price: string;
	readonly currency: string;
	readonly unit: string;
};

export type PurchaseLinkSourceOrder = {
	readonly id: Id<'orders'>;
	readonly number: string;
	readonly ordered_on: PlainDate;
	readonly currency: string;
	readonly kingdee?: { readonly reference?: string | null | undefined } | null | undefined;
	readonly lines?: readonly PurchaseLinkSourceLine[] | null | undefined;
};

export type PurchaseLinkChildInput = {
	readonly id?: Id<'order_line_purchase_links'> | undefined;
	readonly purchase_order?: PurchaseLinkSourceOrder | null | undefined;
	readonly purchase_order_line?: PurchaseLinkSourceLine | null | undefined;
	readonly external_po_no?: string | null | undefined;
	readonly allocated_qty?: string | null | undefined;
};

export type PurchaseLinkLineInput = {
	readonly product: Id<'products'>;
	readonly purchase_order_no?: string | null | undefined;
	readonly purchase_order?: PurchaseLinkSourceOrder | null | undefined;
	readonly purchase_order_line?: PurchaseLinkSourceLine | null | undefined;
	readonly purchase_links?: readonly PurchaseLinkChildInput[] | null | undefined;
};

export type ResolvedPurchaseLinkItem = {
	readonly poId: Id<'orders'> | null;
	readonly poNumber: string;
	readonly poDate: PlainDate | null;
	readonly poUnitPrice: string | null;
	readonly poCurrency: string | null;
	readonly poUnit: string | null;
	readonly allocatedQty: string | null;
};

export type ResolvedPurchaseLinkInfo = {
	readonly poId: Id<'orders'> | null;
	readonly poNumber: string | null;
	readonly poDate: PlainDate | null;
	readonly poUnitPrice: string | null;
	readonly poCurrency: string | null;
	readonly poUnit: string | null;
	readonly multiplePrices: boolean;
	readonly links: readonly ResolvedPurchaseLinkItem[];
};

const resolveOneLink = (
	product: Id<'products'>,
	po: PurchaseLinkSourceOrder | null,
	poLine: PurchaseLinkSourceLine | null,
	fallbackNo: string | null,
	allocatedQty: string | null
): { readonly item: ResolvedPurchaseLinkItem | null; readonly multiplePrices: boolean } => {
	if (po === null) {
		return fallbackNo === null
			? { item: null, multiplePrices: false }
			: {
					item: {
						poId: null,
						poNumber: fallbackNo,
						poDate: null,
						poUnitPrice: null,
						poCurrency: null,
						poUnit: null,
						allocatedQty
					},
					multiplePrices: false
				};
	}
	const poNumber = fallbackNo ?? purchaseOrderRef(po);
	if (poLine !== null) {
		return {
			item: {
				poId: po.id,
				poNumber,
				poDate: po.ordered_on,
				poUnitPrice: poLine.unit_price,
				poCurrency: poLine.currency,
				poUnit: poLine.unit,
				allocatedQty
			},
			multiplePrices: false
		};
	}
	const matched = (po.lines ?? []).filter((entry) => entry.product === product);
	if (matched.length === 0) {
		return {
			item: {
				poId: po.id,
				poNumber,
				poDate: po.ordered_on,
				poUnitPrice: null,
				poCurrency: po.currency,
				poUnit: null,
				allocatedQty
			},
			multiplePrices: false
		};
	}
	const first = matched[0];
	const distinctKeys = new Set(
		matched.map((entry) => `${entry.currency}:${entry.unit_price}:${entry.unit}`)
	);
	return {
		item: {
			poId: po.id,
			poNumber,
			poDate: po.ordered_on,
			poUnitPrice: first?.unit_price ?? null,
			poCurrency: first?.currency ?? po.currency,
			poUnit: first?.unit ?? null,
			allocatedQty
		},
		multiplePrices: distinctKeys.size > 1
	};
};

/** Resolves 1..N linked PO numbers, purchase unit prices, and purchase dates for one sales order line. */
export function resolvePurchaseLinkInfo(line: PurchaseLinkLineInput): ResolvedPurchaseLinkInfo {
	const childLinks = line.purchase_links ?? [];
	if (childLinks.length > 0) {
		const items: ResolvedPurchaseLinkItem[] = [];
		let multi = false;
		const distinctPrices = new Set<string>();
		for (const child of childLinks) {
			const res = resolveOneLink(
				line.product,
				child.purchase_order ?? null,
				child.purchase_order_line ?? null,
				child.external_po_no?.trim() || null,
				child.allocated_qty ?? null
			);
			if (res.multiplePrices) multi = true;
			if (res.item !== null) {
				items.push(res.item);
				if (res.item.poUnitPrice !== null) {
					distinctPrices.add(
						`${res.item.poCurrency ?? ''}:${res.item.poUnitPrice}:${res.item.poUnit ?? ''}`
					);
				}
			}
		}
		if (distinctPrices.size > 1) multi = true;
		const first = items[0] ?? null;
		const numbers = [...new Set(items.map((item) => item.poNumber))];
		return {
			poId: first?.poId ?? null,
			poNumber: numbers.length > 0 ? numbers.join(' & ') : line.purchase_order_no?.trim() || null,
			poDate: first?.poDate ?? null,
			poUnitPrice: first?.poUnitPrice ?? null,
			poCurrency: first?.poCurrency ?? null,
			poUnit: first?.poUnit ?? null,
			multiplePrices: multi,
			links: items
		};
	}

	const fallbackNo = line.purchase_order_no?.trim() || null;
	const single = resolveOneLink(
		line.product,
		line.purchase_order ?? null,
		line.purchase_order_line ?? null,
		fallbackNo,
		null
	);
	if (single.item === null) {
		return {
			poId: null,
			poNumber: null,
			poDate: null,
			poUnitPrice: null,
			poCurrency: null,
			poUnit: null,
			multiplePrices: false,
			links: []
		};
	}
	return {
		poId: single.item.poId,
		poNumber: single.item.poNumber,
		poDate: single.item.poDate,
		poUnitPrice: single.item.poUnitPrice,
		poCurrency: single.item.poCurrency,
		poUnit: single.item.poUnit,
		multiplePrices: single.multiplePrices,
		links: [single.item]
	};
}

export type OrderPurchaseSummary = {
	readonly poNumbers: readonly string[];
	readonly firstPoId: Id<'orders'> | null;
	readonly poDates: readonly PlainDate[];
	readonly prices: readonly {
		readonly unitPrice: string;
		readonly currency: string | null;
		readonly unit: string | null;
	}[];
	readonly hasMultiplePrices: boolean;
};

const compareAscii = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** Aggregates linked PO numbers, purchase unit prices, and purchase dates across all lines (and 1:N links) of a Sales Order. */
export function summarizeOrderPurchaseLinks(
	lines: readonly PurchaseLinkLineInput[]
): OrderPurchaseSummary {
	const poNumbers: string[] = [];
	const seenNumbers = new Set<string>();
	const poDatesSet = new Set<PlainDate>();
	const prices: {
		readonly unitPrice: string;
		readonly currency: string | null;
		readonly unit: string | null;
	}[] = [];
	const seenPrices = new Set<string>();
	let firstPoId: Id<'orders'> | null = null;
	let hasMultiplePrices = false;

	for (const line of lines) {
		const info = resolvePurchaseLinkInfo(line);
		if (info.multiplePrices) hasMultiplePrices = true;
		const items =
			info.links.length > 0
				? info.links
				: info.poNumber !== null
					? [
							{
								poId: info.poId,
								poNumber: info.poNumber,
								poDate: info.poDate,
								poUnitPrice: info.poUnitPrice,
								poCurrency: info.poCurrency,
								poUnit: info.poUnit,
								allocatedQty: null
							}
						]
					: [];
		for (const item of items) {
			if (item.poId !== null && firstPoId === null) firstPoId = item.poId;
			if (!seenNumbers.has(item.poNumber)) {
				seenNumbers.add(item.poNumber);
				poNumbers.push(item.poNumber);
			}
			if (item.poDate !== null) poDatesSet.add(item.poDate);
			if (item.poUnitPrice !== null) {
				const key = `${item.poCurrency ?? ''}:${item.poUnitPrice}:${item.poUnit ?? ''}`;
				if (!seenPrices.has(key)) {
					seenPrices.add(key);
					prices.push({
						unitPrice: item.poUnitPrice,
						currency: item.poCurrency,
						unit: item.poUnit
					});
				}
			}
		}
	}
	if (prices.length > 1) hasMultiplePrices = true;
	return {
		poNumbers,
		firstPoId,
		poDates: [...poDatesSet].toSorted(compareAscii),
		prices,
		hasMultiplePrices
	};
}

// ── Batch write-validation, line sync, and Kingdee child-link reconciliation kernels ──

export type PurchaseLinkBatchEntry = {
	readonly row: number;
	readonly salesLineId: Id<'order_lines'>;
	readonly purchaseOrderId: Id<'orders'> | null;
	readonly purchaseOrderLineId: Id<'order_lines'> | null;
	readonly externalPoNo: string | null;
};

/** Collects deduplicated lookup IDs needed to validate a batch of `order_line_purchase_links` writes. */
export function collectPurchaseLinkBatchIds(entries: readonly PurchaseLinkBatchEntry[]): {
	readonly salesLineIds: readonly Id<'order_lines'>[];
	readonly poIds: readonly Id<'orders'>[];
	readonly poLineIds: readonly Id<'order_lines'>[];
} {
	return {
		salesLineIds: [...new Set(entries.map((e) => e.salesLineId))],
		poIds: [...new Set(entries.flatMap((e) => (e.purchaseOrderId ? [e.purchaseOrderId] : [])))],
		poLineIds: [
			...new Set(entries.flatMap((e) => (e.purchaseOrderLineId ? [e.purchaseOrderLineId] : [])))
		]
	};
}

export type PurchaseLinkBatchRefusalKey =
	| 'errors.order_archived'
	| 'errors.purchase_link_sales_only'
	| 'errors.purchase_link_required'
	| 'errors.purchase_link_invalid'
	| 'errors.ledger_mismatch'
	| 'errors.purchase_link_line_mismatch';

export type PurchaseLinkBatchValidationResult =
	| { readonly ok: true }
	| {
			readonly ok: false;
			readonly row: number;
			readonly key: PurchaseLinkBatchRefusalKey;
			readonly field?: 'purchase_order' | 'purchase_order_line';
	  };

/** Validates a batch of `order_line_purchase_links` writes against resolved parent sales lines, orders, and target POs. */
export function validatePurchaseLinkBatch(args: {
	readonly entries: readonly PurchaseLinkBatchEntry[];
	readonly salesLines: readonly {
		readonly id: Id<'order_lines'>;
		readonly order: Id<'orders'>;
		readonly product: Id<'products'>;
	}[];
	readonly salesOrders: readonly {
		readonly id: Id<'orders'>;
		readonly direction: 'sales' | 'purchasing';
		readonly ledger: Id<'sys_integration'>;
	}[];
	readonly purchaseOrders: readonly PurchaseLinkOrderRow[];
	readonly purchaseOrderLines: readonly PurchaseLinkLineRow[];
}): PurchaseLinkBatchValidationResult {
	const salesLineById = new Map(args.salesLines.map((l) => [l.id, l]));
	const salesOrderById = new Map(args.salesOrders.map((o) => [o.id, o]));
	const poById = new Map(args.purchaseOrders.map((po) => [po.id, po]));
	const poLineById = new Map(args.purchaseOrderLines.map((l) => [l.id, l]));

	for (const entry of args.entries) {
		const salesLine = salesLineById.get(entry.salesLineId);
		const salesOrder = salesLine ? salesOrderById.get(salesLine.order) : undefined;
		if (!salesLine || !salesOrder) {
			return { ok: false, row: entry.row, key: 'errors.order_archived' };
		}
		if (salesOrder.direction !== 'sales') {
			return {
				ok: false,
				row: entry.row,
				key: 'errors.purchase_link_sales_only',
				field: 'purchase_order'
			};
		}
		const trimmedExt = entry.externalPoNo?.trim() || null;
		if (entry.purchaseOrderId === null && trimmedExt === null) {
			return {
				ok: false,
				row: entry.row,
				key: 'errors.purchase_link_required',
				field: 'purchase_order'
			};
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
			return { ok: false, row: entry.row, key: check.key, field: check.field };
		}
	}
	return { ok: true };
}

export type LinePurchaseLinkEntry = {
	readonly row: number;
	readonly order: {
		readonly direction: 'sales' | 'purchasing';
		readonly ledger: Id<'sys_integration'>;
	};
	readonly product: Id<'products'>;
	readonly beforePo: Id<'orders'> | null;
	readonly afterPo: Id<'orders'> | null;
	readonly afterPoLine: Id<'order_lines'> | null;
	readonly beforeNo: string | null;
	readonly setNo: string | null | undefined;
};

/** Collects deduplicated PO and PO-line lookup IDs for a batch of `order_lines` link writes. */
export function collectLinePurchaseLinkLookupIds(entries: readonly LinePurchaseLinkEntry[]): {
	readonly poIds: readonly Id<'orders'>[];
	readonly poLineIds: readonly Id<'order_lines'>[];
} {
	return {
		poIds: [...new Set(entries.flatMap((e) => (e.afterPo ? [e.afterPo] : [])))],
		poLineIds: [...new Set(entries.flatMap((e) => (e.afterPoLine ? [e.afterPoLine] : [])))]
	};
}

export type ResolveLinePurchaseLinksResult =
	| { readonly ok: true; readonly syncedNos: ReadonlyMap<number, string | null> }
	| {
			readonly ok: false;
			readonly row: number;
			readonly key:
				| 'errors.purchase_link_sales_only'
				| 'errors.purchase_link_invalid'
				| 'errors.ledger_mismatch'
				| 'errors.purchase_link_line_mismatch';
			readonly field: 'purchase_order' | 'purchase_order_line';
	  };

/** Validates relational SO -> PO links and derives synced `purchase_order_no` values for an `order_lines` write batch. */
export function resolveLinePurchaseLinksBatch(args: {
	readonly entries: readonly LinePurchaseLinkEntry[];
	readonly purchaseOrders: readonly PurchaseLinkOrderRow[];
	readonly purchaseOrderLines: readonly PurchaseLinkLineRow[];
}): ResolveLinePurchaseLinksResult {
	const poById = new Map(args.purchaseOrders.map((po) => [po.id, po]));
	const poLineById = new Map(args.purchaseOrderLines.map((l) => [l.id, l]));
	const syncedNos = new Map<number, string | null>();
	for (const entry of args.entries) {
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
			return { ok: false, row: entry.row, key: check.key, field: check.field };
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
	return { ok: true, syncedNos };
}

export type SyncedPurchaseLinkLine = {
	readonly id: Id<'order_lines'>;
	readonly order: Id<'orders'>;
	readonly product: Id<'products'>;
	readonly purchase_order_no: string | null;
};

export type SyncedPurchaseLinkOrder<TLedger extends string = string> = {
	readonly id: Id<'orders'>;
	readonly direction: 'sales' | 'purchasing';
	readonly ledger: TLedger;
};

export type ExistingPurchaseLinkRow = {
	readonly id: Id<'order_line_purchase_links'>;
	readonly revision: number;
	readonly sales_line: Id<'order_lines'>;
	readonly purchase_order: Id<'orders'> | null;
	readonly purchase_order_line: Id<'order_lines'> | null;
	readonly external_po_no: string | null;
};

export type MatchedPurchaseOrderRow<TLedger extends string = string> = {
	readonly id: Id<'orders'>;
	readonly ledger: TLedger;
	readonly number: string;
	readonly kingdee?: { readonly reference?: string | null | undefined } | null | undefined;
};

export type MatchedPurchaseOrderLineRow = {
	readonly id: Id<'order_lines'>;
	readonly order: Id<'orders'>;
	readonly product: Id<'products'>;
};

/** Plans query filters for reconciling synced Kingdee sales-line `purchase_order_no` references into child links. */
export function planSyncedPurchaseLinkQuery<
	TLedger extends string,
	TLine extends SyncedPurchaseLinkLine
>(
	lines: readonly TLine[],
	ordersById: ReadonlyMap<Id<'orders'>, SyncedPurchaseLinkOrder<TLedger>>
): {
	readonly salesLines: readonly TLine[];
	readonly lineIds: Id<'order_lines'>[];
	readonly existingLimit: number;
	readonly poWhere: {
		readonly ledger: { readonly in: TLedger[] };
		readonly direction: { readonly eq: 'purchasing' };
		readonly archived: { readonly eq: false };
		readonly or: (
			| { readonly kingdee: { readonly contains: { readonly reference: string } } }
			| { readonly number: { readonly eq: string } }
		)[];
	} | null;
} | null {
	const salesLines = lines.filter((l) => ordersById.get(l.order)?.direction === 'sales');
	if (salesLines.length === 0) return null;
	const lineIds = salesLines.map((l) => l.id);
	const tokens = [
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
	const poWhere =
		tokens.length > 0 && ledgers.length > 0
			? {
					ledger: { in: ledgers },
					direction: { eq: 'purchasing' as const },
					archived: { eq: false as const },
					or: tokens.flatMap((ref) => [
						{ kingdee: { contains: { reference: ref } } },
						{ number: { eq: ref } }
					])
				}
			: null;
	return {
		salesLines,
		lineIds,
		existingLimit: Math.max(100, lineIds.length * 20),
		poWhere
	};
}

const purchaseLinkDiffKey = (entry: {
	readonly purchase_order: Id<'orders'> | null;
	readonly purchase_order_line: Id<'order_lines'> | null;
	readonly external_po_no: string | null;
}): string =>
	`${entry.purchase_order ?? ''}|${entry.purchase_order_line ?? ''}|${entry.external_po_no ?? ''}`;

/** Computes idempotent delete/create sets reconciling `order_line_purchase_links` against Kingdee `purchase_order_no`. */
export function diffSyncedPurchaseLinks<TLedger extends string>(args: {
	readonly salesLines: readonly SyncedPurchaseLinkLine[];
	readonly ordersById: ReadonlyMap<Id<'orders'>, SyncedPurchaseLinkOrder<TLedger>>;
	readonly existingLinks: readonly ExistingPurchaseLinkRow[];
	readonly matchedPos: readonly MatchedPurchaseOrderRow<TLedger>[];
	readonly poLines: readonly MatchedPurchaseOrderLineRow[];
}): {
	readonly toDelete: readonly {
		readonly target: { readonly id: Id<'order_line_purchase_links'>; readonly revision: number };
	}[];
	readonly toCreate: readonly {
		readonly sales_line: Id<'order_lines'>;
		readonly purchase_order: Id<'orders'> | null;
		readonly purchase_order_line: Id<'order_lines'> | null;
		readonly external_po_no: string | null;
	}[];
} {
	const linesByPo = new Map<Id<'orders'>, MatchedPurchaseOrderLineRow[]>();
	for (const poLine of args.poLines) {
		const list = linesByPo.get(poLine.order);
		if (list) list.push(poLine);
		else linesByPo.set(poLine.order, [poLine]);
	}
	const candidatesByLedger = new Map<TLedger, MatchedPurchaseOrderRow<TLedger>[]>();
	for (const po of args.matchedPos) {
		const list = candidatesByLedger.get(po.ledger);
		if (list) list.push(po);
		else candidatesByLedger.set(po.ledger, [po]);
	}
	const existingByLine = new Map<Id<'order_lines'>, ExistingPurchaseLinkRow[]>();
	for (const row of args.existingLinks) {
		const list = existingByLine.get(row.sales_line);
		if (list) list.push(row);
		else existingByLine.set(row.sales_line, [row]);
	}

	const toDelete: {
		readonly target: { readonly id: Id<'order_line_purchase_links'>; readonly revision: number };
	}[] = [];
	const toCreate: {
		readonly sales_line: Id<'order_lines'>;
		readonly purchase_order: Id<'orders'> | null;
		readonly purchase_order_line: Id<'order_lines'> | null;
		readonly external_po_no: string | null;
	}[] = [];

	for (const line of args.salesLines) {
		const order = args.ordersById.get(line.order);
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
		const desiredKeys = new Set(desired.map(purchaseLinkDiffKey));
		const currentKeys = new Set(current.map(purchaseLinkDiffKey));
		for (const row of current) {
			if (!desiredKeys.has(purchaseLinkDiffKey(row))) {
				toDelete.push({ target: { id: row.id, revision: row.revision } });
			}
		}
		for (const item of desired) {
			if (!currentKeys.has(purchaseLinkDiffKey(item))) {
				toCreate.push({
					sales_line: line.id,
					purchase_order: item.purchase_order,
					purchase_order_line: item.purchase_order_line,
					external_po_no: item.external_po_no
				});
			}
		}
	}
	return { toDelete, toCreate };
}
