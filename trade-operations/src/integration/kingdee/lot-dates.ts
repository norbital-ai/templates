import { Effect, Schema } from 'effect';
import { PlainDate } from '@norbital-ai/fuselage';
import { readChangedSnapshot, snapshotStatement } from './changed-snapshot.js';
import { kingdeeStockAvailabilityAccount } from './configuration.js';
import { checked } from './order-source.js';
import type { DatabaseContext } from './polling.js';

// Audited, uncancelled documents only. Receipts are types 1 and 10, transfers 41, deliveries 21; a red document (a
// return) is neither a first receipt nor a sale.
const lotDates = snapshotStatement(`/* kingdee-lot-dates */
 SELECT TOP (10001) CONVERT(varchar(20),i.FItemID) AS product_code,i.FBatchNo AS lot_number,
  CONVERT(varchar(20),i.FStockID) AS warehouse_code,
  CONVERT(varchar(10),MIN(CASE WHEN h.FTranType IN (1,10) AND h.FROB=1 THEN h.FDate END),23) AS received_on,
  CONVERT(varchar(10),MIN(CASE WHEN e.FDCStockID=i.FStockID
   AND (h.FTranType=41 OR (h.FTranType IN (1,10) AND h.FROB=1)) THEN h.FDate END),23) AS arrived_on,
  CONVERT(varchar(10),MAX(CASE WHEN h.FTranType=21 AND h.FROB=1 THEN h.FDate END),23) AS shipped_on
 FROM (SELECT DISTINCT FItemID,FBatchNo,FStockID FROM dbo.ICInventory
  WHERE FQty<>0 AND NULLIF(LTRIM(RTRIM(FBatchNo)),N'') IS NOT NULL) i
 JOIN dbo.ICStockBillEntry e ON e.FItemID=i.FItemID AND e.FBatchNo=i.FBatchNo
 JOIN dbo.ICStockBill h ON h.FInterID=e.FInterID
 WHERE @probe=0 AND h.FCancellation=0 AND h.FCheckerID>0 AND h.FDate>'19010101'
 GROUP BY i.FItemID,i.FBatchNo,i.FStockID
 ORDER BY i.FItemID,i.FBatchNo,i.FStockID
 FOR JSON PATH`);
const day = Schema.optionalKey(Schema.String);
const payloadSchema = Schema.fromJsonString(
	Schema.Array(
		Schema.Struct({
			product_code: Schema.String,
			lot_number: Schema.String,
			warehouse_code: Schema.String,
			received_on: day,
			arrived_on: day,
			shipped_on: day
		})
	)
);
type LotDates = {
	/** First received into the company, wherever it has moved since. */
	readonly received_on: PlainDate | null;
	/** First came into the warehouse it is in now. */
	readonly arrived_on: PlainDate | null;
	/** Last delivered to a customer, from any warehouse. */
	readonly shipped_on: PlainDate | null;
};
const lotKey = (product_code: string, lot_number: string, warehouse_code: string) =>
	JSON.stringify([product_code, lot_number.trim(), warehouse_code]);
const unknownDates: LotDates = { received_on: null, arrived_on: null, shipped_on: null };

/** When each lot in stock came in, reached its warehouse and last went out, by Kingdee's own documents. */
export const readLotDates = Effect.fnUntraced(function* (
	ctx: DatabaseContext & { readonly configuration: unknown }
) {
	const account = kingdeeStockAvailabilityAccount(ctx.configuration);
	if (account === null) return () => unknownDates;
	const { entries } = yield* readChangedSnapshot(ctx, lotDates, account, '');
	const rows = yield* checked(() => Schema.decodeUnknownSync(payloadSchema)(entries ?? '[]'));
	const date = (value: string | undefined) => (value ? (PlainDate.parse(value) ?? null) : null);
	const byLot = new Map(
		rows.map((row) => [
			lotKey(row.product_code, row.lot_number, row.warehouse_code),
			{
				received_on: date(row.received_on),
				arrived_on: date(row.arrived_on),
				shipped_on: date(row.shipped_on)
			}
		])
	);
	return (product_code: string, lot_number: string | null, warehouse_code: string): LotDates =>
		byLot.get(lotKey(product_code, lot_number ?? '', warehouse_code)) ?? unknownDates;
});
