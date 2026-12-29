// Direct-import formal verification of `src/service/purchase_link/+service.ts`.
// Proves SO->PO link validation (sales-only, active purchasing PO, same ledger, matching PO line product),
// Kingdee `purchase_order_no` synchronization, unique Kingdee PO matching, and order-level PO summarization.
import { PlainDate, type Id } from '@norbital-ai/fuselage/pure';
import {
	matchKingdeePurchaseOrder,
	purchaseOrderRef,
	resolvePurchaseLinkInfo,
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

/** Validation, Kingdee PO text sync, matching, and summary invariants hold across every reachable case. */
export function purchaseLinkInvariantsHold() {
	const ledger1 = testId<'sys_integration'>('k1');
	const ledger2 = testId<'sys_integration'>('k2');
	const po1Id = testId<'orders'>('po1');
	const po2Id = testId<'orders'>('po2');
	const p1 = testId<'products'>('p1');
	const p2 = testId<'products'>('p2');
	const pol1 = testId<'order_lines'>('pol1');
	const pol2 = testId<'order_lines'>('pol2');
	const poDate = PlainDate.make('2026-05-01');

	const po1 = {
		id: po1Id,
		direction: 'purchasing' as const,
		ledger: linkCase === 'wrong_ledger' ? ledger2 : ledger1,
		archived: linkCase === 'archived_po',
		number: 'TR-2026-0010',
		ordered_on: poDate,
		currency: 'CNY',
		kingdee: { reference: 'POORD0010' }
	};
	const poLine1 = {
		id: pol1,
		order: po1Id,
		product: linkCase === 'wrong_line_product' ? p2 : p1,
		unit_price: '9.5000',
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
		beforeNo:
			syncCase === 'unlink_clear' ? 'POORD0010' : syncCase === 'external_text' ? 'EXT-1' : null,
		setNo: syncCase === 'link_override' ? 'CUSTOM-PO' : undefined
	});
	if (syncCase === 'link_auto' && synced !== 'POORD0010') return false;
	if (syncCase === 'link_override' && synced !== 'CUSTOM-PO') return false;
	if (syncCase === 'unlink_clear' && synced !== null) return false;
	if (syncCase === 'external_text' && synced !== 'EXT-1') return false;

	const uniqueMatch = matchKingdeePurchaseOrder({
		purchaseOrderNo: 'POORD0010',
		product: p1,
		purchaseOrders: [
			{
				id: po1Id,
				number: 'TR-2026-0010',
				kingdee: { reference: 'POORD0010' },
				lines: [{ id: pol1, product: p1 }]
			},
			{
				id: po2Id,
				number: 'TR-2026-0011',
				kingdee: { reference: 'POORD0011' },
				lines: [{ id: pol2, product: p2 }]
			}
		]
	});
	if (uniqueMatch.purchase_order !== po1Id || uniqueMatch.purchase_order_line !== pol1)
		return false;

	const ambiguousMatch = matchKingdeePurchaseOrder({
		purchaseOrderNo: 'POORD0010',
		product: p1,
		purchaseOrders: [
			{ id: po1Id, number: 'TR-1', kingdee: { reference: 'POORD0010' }, lines: [] },
			{ id: po2Id, number: 'TR-2', kingdee: { reference: 'POORD0010' }, lines: [] }
		]
	});
	if (ambiguousMatch.purchase_order !== null) return false;

	const resolvedExact = resolvePurchaseLinkInfo({
		product: p1,
		purchase_order_no: 'POORD0010',
		purchase_order: { ...po1, lines: [poLine1] },
		purchase_order_line: poLine1
	});
	if (
		resolvedExact.poId !== po1Id ||
		resolvedExact.poNumber !== 'POORD0010' ||
		resolvedExact.poDate !== poDate ||
		resolvedExact.poUnitPrice !== '9.5000'
	)
		return false;

	const summary = summarizeOrderPurchaseLinks([
		{
			product: p1,
			purchase_order_no: 'POORD0010',
			purchase_order: { ...po1, lines: [poLine1] },
			purchase_order_line: poLine1
		},
		{
			product: p2,
			purchase_order_no: 'EXT-99',
			purchase_order: null,
			purchase_order_line: null
		}
	]);
	return (
		summary.poNumbers.length === 2 &&
		summary.firstPoId === po1Id &&
		summary.poDates.length === 1 &&
		summary.poDates[0] === poDate &&
		summary.prices.length === 1
	);
}
