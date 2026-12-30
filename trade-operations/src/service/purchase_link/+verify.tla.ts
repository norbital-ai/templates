// Direct-import formal verification of `src/service/purchase_link/+service.ts`.
// Proves SO->PO 1:N link validation, Kingdee `FEntrySelfS0173` single/multi formatting (<= 255 chars),
// delimiter-safe Kingdee parsing, unique PO matching, and multi-PO line/order summarization.
import { PlainDate, type Id } from '@norbital-ai/fuselage/pure';
import {
	KINGDEE_PO_FIELD_MAX,
	collectLinePurchaseLinkLookupIds,
	formatKingdeePurchaseLinks,
	matchKingdeePurchaseOrder,
	parseKingdeePurchaseLinks,
	purchaseOrderRef,
	resolveLinePurchaseLinksBatch,
	resolvePurchaseLinkInfo,
	splitKingdeePurchaseRefs,
	summarizeOrderPurchaseLinks,
	syncPurchaseOrderNo,
	validatePurchaseLink
} from './+service.ts';

const isTestId = <T extends string>(raw: string): raw is Id<T> => raw.length > 0;
const testId = <T extends string>(raw: string): Id<T> => {
	if (!isTestId<T>(raw)) throw new RangeError('Empty test id');
	return raw;
};

type LinkCase =
	| 'none'
	| 'valid_order_only'
	| 'valid_with_line'
	| 'on_purchasing_order'
	| 'wrong_ledger'
	| 'archived_po'
	| 'wrong_line_product'
	| 'orphan_line';

type SyncCase = 'link_auto' | 'link_override' | 'unlink_clear' | 'external_text';

let linkCase: LinkCase = 'none';
let syncCase: SyncCase = 'link_auto';

export function setPurchaseLinkCase(nextLink: LinkCase, nextSync: SyncCase) {
	linkCase = nextLink;
	syncCase = nextSync;
}

/** Validation, Kingdee 1:N formatting/parsing, matching, and summary invariants hold across every reachable case. */
export function purchaseLinkInvariantsHold() {
	const ledger1 = testId<'sys_integration'>('k1');
	const ledger2 = testId<'sys_integration'>('k2');
	const po1Id = testId<'orders'>('po1');
	const po2Id = testId<'orders'>('po2');
	const p1 = testId<'products'>('p1');
	const p2 = testId<'products'>('p2');
	const pol1 = testId<'order_lines'>('pol1');
	const pol2 = testId<'order_lines'>('pol2');
	const poDate1 = PlainDate.make('2026-05-01');
	const poDate2 = PlainDate.make('2026-05-05');

	const po1 = {
		id: po1Id,
		direction: 'purchasing' as const,
		ledger: linkCase === 'wrong_ledger' ? ledger2 : ledger1,
		archived: linkCase === 'archived_po',
		number: 'TR-2026-0010',
		ordered_on: poDate1,
		currency: 'CNY',
		kingdee: { reference: 'POORD0010' }
	};
	const po2 = {
		id: po2Id,
		direction: 'purchasing' as const,
		ledger: ledger1,
		archived: false,
		number: 'TR-2026-0011',
		ordered_on: poDate2,
		currency: 'CNY',
		kingdee: { reference: 'POORD0011' }
	};
	const poLine1 = {
		id: pol1,
		order: po1Id,
		product: linkCase === 'wrong_line_product' ? p2 : p1,
		unit_price: '9.5000',
		currency: 'CNY',
		unit: 'kg'
	};
	const poLine2 = {
		id: pol2,
		order: po2Id,
		product: p1,
		unit_price: '10.2000',
		currency: 'CNY',
		unit: 'kg'
	};

	const orderDir =
		linkCase === 'on_purchasing_order' ? ('purchasing' as const) : ('sales' as const);
	const purchaseOrderId = linkCase === 'none' || linkCase === 'orphan_line' ? null : po1Id;
	const purchaseOrderLineId =
		linkCase === 'valid_with_line' ||
		linkCase === 'wrong_line_product' ||
		linkCase === 'orphan_line'
			? pol1
			: null;

	const validation = validatePurchaseLink({
		order: { direction: orderDir, ledger: ledger1 },
		lineProduct: p1,
		purchaseOrderId,
		purchaseOrderLineId,
		purchaseOrder: purchaseOrderId === null ? undefined : po1,
		purchaseOrderLine: purchaseOrderLineId === null ? undefined : poLine1
	});

	if (
		(linkCase === 'none' || linkCase === 'valid_order_only' || linkCase === 'valid_with_line') &&
		!validation.ok
	)
		return false;
	if (
		linkCase === 'on_purchasing_order' &&
		(validation.ok || validation.key !== 'errors.purchase_link_sales_only')
	)
		return false;
	if (linkCase === 'wrong_ledger' && (validation.ok || validation.key !== 'errors.ledger_mismatch'))
		return false;
	if (
		linkCase === 'archived_po' &&
		(validation.ok || validation.key !== 'errors.purchase_link_invalid')
	)
		return false;
	if (
		(linkCase === 'wrong_line_product' || linkCase === 'orphan_line') &&
		(validation.ok || validation.key !== 'errors.purchase_link_line_mismatch')
	)
		return false;

	if (purchaseOrderRef(po1) !== 'POORD0010') return false;
	if (purchaseOrderRef({ number: 'TR-1', kingdee: null }) !== 'TR-1') return false;

	const synced = syncPurchaseOrderNo({
		beforePurchaseOrder: syncCase === 'unlink_clear' ? po1Id : null,
		afterPurchaseOrder: syncCase === 'link_auto' || syncCase === 'link_override' ? po1Id : null,
		linkedPo: syncCase === 'link_auto' || syncCase === 'link_override' ? po1 : undefined,
		beforeNo: syncCase === 'unlink_clear' ? 'POORD0010' : 'EXT-01',
		setNo:
			syncCase === 'link_override'
				? 'CUSTOM-9'
				: syncCase === 'external_text'
					? 'EXT-02'
					: undefined
	});
	if (syncCase === 'link_auto' && synced !== 'POORD0010') return false;
	if (syncCase === 'link_override' && synced !== 'CUSTOM-9') return false;
	if (syncCase === 'unlink_clear' && synced !== null) return false;
	if (syncCase === 'external_text' && synced !== 'EXT-02') return false;

	// 1:N Kingdee FEntrySelfS0173 formatting invariants:
	// 0 links -> null; 1 link -> exact FBillNo; 2+ links -> deduplicated '&'-joined, strictly <= 255 chars.
	if (formatKingdeePurchaseLinks([]) !== null) return false;
	if (formatKingdeePurchaseLinks([{ purchase_order: po1 }]) !== 'POORD0010') return false;
	const multiFmt = formatKingdeePurchaseLinks([
		{ purchase_order: po1 },
		{ purchase_order: po2 },
		{ purchase_order: po1 },
		{ external_po_no: 'EXT-77' }
	]);
	if (multiFmt !== 'POORD0010&POORD0011&EXT-77') return false;
	if (multiFmt.length > KINGDEE_PO_FIELD_MAX) return false;
	const longFormatted = formatKingdeePurchaseLinks(
		Array.from({ length: 40 }, (_, i) => ({
			external_po_no: `POORD-${String(i).padStart(6, '0')}`
		}))
	);
	if (longFormatted === null || longFormatted.length > KINGDEE_PO_FIELD_MAX) return false;

	// Parsing & single/multi matching invariants
	const split = splitKingdeePurchaseRefs('POORD0010 & POORD0011，EXT-77; POORD0010');
	if (
		split.length !== 3 ||
		split[0] !== 'POORD0010' ||
		split[1] !== 'POORD0011' ||
		split[2] !== 'EXT-77'
	) {
		return false;
	}
	const candidates = [
		{ id: po1Id, number: po1.number, kingdee: po1.kingdee, lines: [{ id: pol1, product: p1 }] },
		{ id: po2Id, number: po2.number, kingdee: po2.kingdee, lines: [{ id: pol2, product: p1 }] }
	];
	const singleMatched = matchKingdeePurchaseOrder({
		purchaseOrderNo: 'POORD0010',
		product: p1,
		purchaseOrders: candidates
	});
	if (singleMatched.purchase_order !== po1Id || singleMatched.purchase_order_line !== pol1)
		return false;

	const parsedMulti = parseKingdeePurchaseLinks({
		purchaseOrderNo: 'POORD0010&POORD0011&EXT-77',
		product: p1,
		purchaseOrders: candidates
	});
	if (parsedMulti.length !== 3) return false;
	if (parsedMulti[0]?.purchase_order !== po1Id || parsedMulti[0]?.external_po_no !== null)
		return false;
	if (parsedMulti[1]?.purchase_order !== po2Id || parsedMulti[1]?.purchase_order_line !== pol2)
		return false;
	if (parsedMulti[2]?.purchase_order !== null || parsedMulti[2]?.external_po_no !== 'EXT-77')
		return false;

	// Multi-PO line & order summary invariants
	const lineInfo = resolvePurchaseLinkInfo({
		product: p1,
		purchase_links: [
			{ purchase_order: po1, purchase_order_line: poLine1, allocated_qty: '6.000' },
			{ purchase_order: po2, purchase_order_line: poLine2, allocated_qty: '4.000' }
		]
	});
	if (
		lineInfo.links.length !== 2 ||
		lineInfo.poNumber !== 'POORD0010 & POORD0011' ||
		!lineInfo.multiplePrices
	)
		return false;

	const summary = summarizeOrderPurchaseLinks([
		{
			product: p1,
			purchase_links: [
				{ purchase_order: po1, purchase_order_line: poLine1 },
				{ purchase_order: po2, purchase_order_line: poLine2 }
			]
		}
	]);
	if (
		summary.poNumbers.length !== 2 ||
		summary.poDates.length !== 2 ||
		summary.prices.length !== 2 ||
		!summary.hasMultiplePrices ||
		summary.firstPoId !== po1Id
	) {
		return false;
	}

	const lineEntries = [
		{
			row: 0,
			order: { direction: orderDir, ledger: ledger1 },
			product: p1,
			beforePo: syncCase === 'unlink_clear' ? po1Id : null,
			afterPo: purchaseOrderId,
			afterPoLine: purchaseOrderLineId,
			beforeNo: syncCase === 'unlink_clear' ? 'POORD0010' : 'EXT-01',
			setNo:
				syncCase === 'link_override'
					? 'CUSTOM-9'
					: syncCase === 'external_text'
						? 'EXT-02'
						: undefined
		}
	];
	const lineIds = collectLinePurchaseLinkLookupIds(lineEntries);
	if (lineIds.poIds.length !== (purchaseOrderId ? 1 : 0)) return false;
	if (lineIds.poLineIds.length !== (purchaseOrderLineId ? 1 : 0)) return false;

	const resolvedBatch = resolveLinePurchaseLinksBatch({
		entries: lineEntries,
		purchaseOrders: [po1],
		purchaseOrderLines: [poLine1]
	});
	if (validation.ok !== resolvedBatch.ok) return false;
	if (resolvedBatch.ok && !resolvedBatch.syncedNos.has(0)) return false;

	return true;
}
