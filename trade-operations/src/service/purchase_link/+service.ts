// Pure zero-runtime-dep Sales Order <-> Purchase Order line linking, Kingdee PO text sync, and display summarization service.
import type { Id, PlainDate } from '@norbital-ai/fuselage/pure';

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

/** Validates relational SO -> PO (and optional PO line) links on `order_lines` writes. */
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
 * Deterministically resolves a Kingdee `SEOrderEntry.FEntrySelfS0173` string to a unique mirrored PO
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

export type PurchaseLinkSourceLine = {
	readonly id?: Id<'order_lines'> | undefined;
	readonly product: Id<'products'>;
	readonly unit_price: string;
	readonly currency: string;
	readonly unit: string;
};

export type PurchaseLinkLineInput = {
	readonly product: Id<'products'>;
	readonly purchase_order_no?: string | null | undefined;
	readonly purchase_order?:
		| {
				readonly id: Id<'orders'>;
				readonly number: string;
				readonly ordered_on: PlainDate;
				readonly currency: string;
				readonly kingdee?: { readonly reference?: string | null | undefined } | null | undefined;
				readonly lines?: readonly PurchaseLinkSourceLine[] | null | undefined;
		  }
		| null
		| undefined;
	readonly purchase_order_line?: PurchaseLinkSourceLine | null | undefined;
};

export type ResolvedPurchaseLinkInfo = {
	readonly poId: Id<'orders'> | null;
	readonly poNumber: string | null;
	readonly poDate: PlainDate | null;
	readonly poUnitPrice: string | null;
	readonly poCurrency: string | null;
	readonly poUnit: string | null;
	readonly multiplePrices: boolean;
};

/** Resolves PO number, purchase unit price, and purchase date for one sales order line. */
export function resolvePurchaseLinkInfo(line: PurchaseLinkLineInput): ResolvedPurchaseLinkInfo {
	const po = line.purchase_order ?? null;
	const fallbackNo = line.purchase_order_no?.trim() || null;
	if (po === null) {
		return {
			poId: null,
			poNumber: fallbackNo,
			poDate: null,
			poUnitPrice: null,
			poCurrency: null,
			poUnit: null,
			multiplePrices: false
		};
	}
	const poNumber = fallbackNo ?? purchaseOrderRef(po);
	const exactLine = line.purchase_order_line ?? null;
	if (exactLine !== null) {
		return {
			poId: po.id,
			poNumber,
			poDate: po.ordered_on,
			poUnitPrice: exactLine.unit_price,
			poCurrency: exactLine.currency,
			poUnit: exactLine.unit,
			multiplePrices: false
		};
	}
	const matched = (po.lines ?? []).filter((entry) => entry.product === line.product);
	if (matched.length === 0) {
		return {
			poId: po.id,
			poNumber,
			poDate: po.ordered_on,
			poUnitPrice: null,
			poCurrency: po.currency,
			poUnit: null,
			multiplePrices: false
		};
	}
	const first = matched[0];
	const distinctKeys = new Set(
		matched.map((entry) => `${entry.currency}:${entry.unit_price}:${entry.unit}`)
	);
	return {
		poId: po.id,
		poNumber,
		poDate: po.ordered_on,
		poUnitPrice: first?.unit_price ?? null,
		poCurrency: first?.currency ?? po.currency,
		poUnit: first?.unit ?? null,
		multiplePrices: distinctKeys.size > 1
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

/** Aggregates linked PO numbers, purchase unit prices, and purchase dates across all lines of a Sales Order. */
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
		if (info.poId !== null && firstPoId === null) firstPoId = info.poId;
		if (info.poNumber !== null && !seenNumbers.has(info.poNumber)) {
			seenNumbers.add(info.poNumber);
			poNumbers.push(info.poNumber);
		}
		if (info.poDate !== null) poDatesSet.add(info.poDate);
		if (info.multiplePrices) hasMultiplePrices = true;
		if (info.poUnitPrice !== null) {
			const key = `${info.poCurrency ?? ''}:${info.poUnitPrice}:${info.poUnit ?? ''}`;
			if (!seenPrices.has(key)) {
				seenPrices.add(key);
				prices.push({
					unitPrice: info.poUnitPrice,
					currency: info.poCurrency,
					unit: info.poUnit
				});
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
