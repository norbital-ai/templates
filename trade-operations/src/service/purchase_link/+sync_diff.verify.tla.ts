// Direct-import formal verification of `order_line_purchase_links` batch validation and idempotent Kingdee sync diffing.
import { PlainDate, type Id } from '@norbital-ai/fuselage/pure';
import {
	collectPurchaseLinkBatchIds,
	diffSyncedPurchaseLinks,
	planSyncedPurchaseLinkQuery,
	validatePurchaseLinkBatch
} from './+service.ts';

const isTestId = <T extends string>(raw: string): raw is Id<T> => raw.length > 0;
const testId = <T extends string>(raw: string): Id<T> => {
	if (!isTestId<T>(raw)) throw new RangeError('Empty test id');
	return raw;
};

type BatchCase = 'valid_po' | 'valid_ext' | 'missing_line' | 'purchasing_parent' | 'empty_both';

let batchCase: BatchCase = 'valid_po';

export function setBatchCase(nextBatch: BatchCase) {
	batchCase = nextBatch;
}

/** Batch validation and synced child-link diffing converge to a fixed point across every reachable case. */
export function purchaseLinkBatchAndSyncDiffHold() {
	const ledger1 = testId<'sys_integration'>('k1');
	const soId = testId<'orders'>('so1');
	const po1Id = testId<'orders'>('po1');
	const po2Id = testId<'orders'>('po2');
	const p1 = testId<'products'>('p1');
	const slId = testId<'order_lines'>('sl1');
	const pol1 = testId<'order_lines'>('pol1');
	const pol2 = testId<'order_lines'>('pol2');
	const linkRow1 = testId<'order_line_purchase_links'>('lnk1');
	const linkRow2 = testId<'order_line_purchase_links'>('lnk2');
	const po1 = {
		id: po1Id,
		direction: 'purchasing' as const,
		ledger: ledger1,
		archived: false,
		number: 'TR-2026-0010',
		ordered_on: PlainDate.make('2026-05-01'),
		currency: 'CNY',
		kingdee: { reference: 'POORD0010' }
	};
	const po2 = {
		id: po2Id,
		direction: 'purchasing' as const,
		ledger: ledger1,
		archived: false,
		number: 'TR-2026-0011',
		ordered_on: PlainDate.make('2026-05-05'),
		currency: 'CNY',
		kingdee: { reference: 'POORD0011' }
	};
	const poLine1 = {
		id: pol1,
		order: po1Id,
		product: p1,
		unit_price: '9.5000',
		currency: 'CNY',
		unit: 'kg'
	};

	const batchEntry = {
		row: 0,
		salesLineId: slId,
		purchaseOrderId: batchCase === 'valid_po' ? po1Id : null,
		purchaseOrderLineId: batchCase === 'valid_po' ? pol1 : null,
		externalPoNo: batchCase === 'valid_ext' ? ' EXT-99 ' : batchCase === 'empty_both' ? '   ' : null
	};
	const collectedBatch = collectPurchaseLinkBatchIds([batchEntry, batchEntry]);
	if (collectedBatch.salesLineIds.length !== 1) return false;
	if (collectedBatch.poIds.length !== (batchCase === 'valid_po' ? 1 : 0)) return false;
	if (collectedBatch.poLineIds.length !== (batchCase === 'valid_po' ? 1 : 0)) return false;

	const batchResult = validatePurchaseLinkBatch({
		entries: [batchEntry],
		salesLines: batchCase === 'missing_line' ? [] : [{ id: slId, order: soId, product: p1 }],
		salesOrders: [
			{
				id: soId,
				direction: batchCase === 'purchasing_parent' ? 'purchasing' : 'sales',
				ledger: ledger1
			}
		],
		purchaseOrders: [po1],
		purchaseOrderLines: [poLine1]
	});
	if ((batchCase === 'valid_po' || batchCase === 'valid_ext') && !batchResult.ok) return false;
	if (
		batchCase === 'missing_line' &&
		(batchResult.ok || batchResult.key !== 'errors.order_archived')
	)
		return false;
	if (
		batchCase === 'purchasing_parent' &&
		(batchResult.ok || batchResult.key !== 'errors.purchase_link_sales_only')
	)
		return false;
	if (
		batchCase === 'empty_both' &&
		(batchResult.ok || batchResult.key !== 'errors.purchase_link_required')
	)
		return false;

	const syncOrders = new Map([
		[soId, { id: soId, direction: 'sales' as const, ledger: ledger1 }],
		[po1Id, { id: po1Id, direction: 'purchasing' as const, ledger: ledger1 }]
	]);
	const syncLines = [
		{
			id: slId,
			order: soId,
			product: p1,
			purchase_order_no: batchCase === 'empty_both' ? null : 'POORD0010&EXT-77'
		},
		{ id: pol1, order: po1Id, product: p1, purchase_order_no: 'IGNORED' }
	];
	const queryPlan = planSyncedPurchaseLinkQuery(syncLines, syncOrders);
	if (queryPlan === null || queryPlan.salesLines.length !== 1) return false;
	if (batchCase === 'empty_both' && queryPlan.poWhere !== null) return false;
	if (
		batchCase !== 'empty_both' &&
		(queryPlan.poWhere === null || queryPlan.poWhere.or.length !== 4)
	)
		return false;

	const initialExisting = [
		{
			id: linkRow1,
			revision: 1,
			sales_line: slId,
			purchase_order: po2Id,
			purchase_order_line: pol2,
			external_po_no: null
		},
		{
			id: linkRow2,
			revision: 1,
			sales_line: slId,
			purchase_order: null,
			purchase_order_line: null,
			external_po_no: 'EXT-77'
		}
	];
	const firstDiff = diffSyncedPurchaseLinks({
		salesLines: queryPlan.salesLines,
		ordersById: syncOrders,
		existingLinks: initialExisting,
		matchedPos: [
			{ id: po1Id, ledger: ledger1, number: po1.number, kingdee: po1.kingdee },
			{ id: po2Id, ledger: ledger1, number: po2.number, kingdee: po2.kingdee }
		],
		poLines: [
			{ id: pol1, order: po1Id, product: p1 },
			{ id: pol2, order: po2Id, product: p1 }
		]
	});
	const deletedIds = new Set(firstDiff.toDelete.map((d) => d.target.id));
	const afterApply = [
		...initialExisting.filter((row) => !deletedIds.has(row.id)),
		...firstDiff.toCreate.map((item, idx) => ({
			id: testId<'order_line_purchase_links'>(`new-${idx}`),
			revision: 1,
			...item
		}))
	];
	const secondDiff = diffSyncedPurchaseLinks({
		salesLines: queryPlan.salesLines,
		ordersById: syncOrders,
		existingLinks: afterApply,
		matchedPos: [
			{ id: po1Id, ledger: ledger1, number: po1.number, kingdee: po1.kingdee },
			{ id: po2Id, ledger: ledger1, number: po2.number, kingdee: po2.kingdee }
		],
		poLines: [
			{ id: pol1, order: po1Id, product: p1 },
			{ id: pol2, order: po2Id, product: p1 }
		]
	});
	return secondDiff.toDelete.length === 0 && secondDiff.toCreate.length === 0;
}
