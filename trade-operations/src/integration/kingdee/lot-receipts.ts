import { Effect, Schema } from 'effect';
import { PlainDate, type SyncCtx } from '@norbital-ai/fuselage';
import { readChangedSnapshot, snapshotStatement } from './changed-snapshot.js';
import { kingdeeStockAvailabilityAccount } from './configuration.js';
import { checked } from './order-source.js';

const lotReceipts = snapshotStatement(`/* kingdee-lot-receipts */
 SELECT TOP (10001) CONVERT(varchar(20),e.FItemID) AS product_code,e.FBatchNo AS lot_number,
  CONVERT(varchar(10),MIN(h.FDate),23) AS received_on
 FROM dbo.ICStockBillEntry e JOIN dbo.ICStockBill h ON h.FInterID=e.FInterID
 WHERE @probe=0 AND h.FTranType IN (1,10) AND h.FROB=1 AND h.FCancellation=0 AND h.FCheckerID>0
  AND h.FDate>'19010101' AND NULLIF(LTRIM(RTRIM(e.FBatchNo)),N'') IS NOT NULL
  AND EXISTS (SELECT 1 FROM dbo.ICInventory i WHERE i.FItemID=e.FItemID AND i.FBatchNo=e.FBatchNo AND i.FQty<>0)
 GROUP BY e.FItemID,e.FBatchNo
 ORDER BY e.FItemID,e.FBatchNo
 FOR JSON PATH`);
const payloadSchema = Schema.fromJsonString(
	Schema.Array(
		Schema.Struct({
			product_code: Schema.String,
			lot_number: Schema.String,
			received_on: Schema.String
		})
	)
);
export const lotKey = (product_code: string, lot_number: string) =>
	JSON.stringify([product_code, lot_number.trim()]);

/** The day each lot in stock first came into the company, by its first audited receipt. */
export const readLotReceipts = Effect.fnUntraced(function* (ctx: SyncCtx<'kingdee'>) {
	const account = kingdeeStockAvailabilityAccount(ctx.configuration);
	if (account === null) return new Map<string, PlainDate>();
	const { entries } = yield* readChangedSnapshot(ctx, lotReceipts, account, '');
	const rows = yield* checked(() => Schema.decodeUnknownSync(payloadSchema)(entries ?? '[]'));
	return new Map(
		rows.flatMap((row) => {
			const received_on = PlainDate.parse(row.received_on);
			return received_on ? [[lotKey(row.product_code, row.lot_number), received_on] as const] : [];
		})
	);
});
