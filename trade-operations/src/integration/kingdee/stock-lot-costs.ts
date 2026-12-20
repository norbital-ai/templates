import { BigDecimal, Effect, Schema } from 'effect';
import type { InstanceId, SyncCtx, Json } from '@norbital-ai/fuselage';
import { currency, PlainDate } from './polling.js';
import { kingdeeStockLotCostAccount } from './configuration.js';
import { readChangedSnapshot, snapshotFingerprint, snapshotStatement } from './changed-snapshot.js';
import { checked } from './order-source.js';
import { SourceRowInvalid, SourceUnavailable, type DatabaseContext } from './polling.js';
import { numeric } from '../../lib/commercial.js';

// What was paid for a lot over what came, for every lot in stock: receipts of one lot differ by a rounding, and a later
// one may be dearer. A lot with a receipt not priced yet has no cost.
const lotCosts = snapshotStatement(`/* kingdee-stock-lot-costs */
 SELECT TOP (10001) CONVERT(varchar(20),held.FItemID) AS product_code, held.FBatchNo AS lot_number,
  u.FName AS unit, CONVERT(varchar(10),MIN(h.FDate),23) AS received_on,
  CONVERT(varchar(100),SUM(e.FQty)) AS received_qty, CONVERT(varchar(100),SUM(e.FAmount)) AS received_amount
 FROM (SELECT DISTINCT i.FItemID,i.FBatchNo FROM dbo.ICInventory i
  WHERE @probe=0 AND i.FQty>0 AND NULLIF(LTRIM(RTRIM(i.FBatchNo)),N'') IS NOT NULL) held
 JOIN dbo.ICStockBillEntry e ON e.FItemID=held.FItemID AND e.FBatchNo=held.FBatchNo
 JOIN dbo.ICStockBill h ON h.FInterID=e.FInterID AND h.FTranType=1 AND h.FCancellation=0 AND h.FCheckDate>'19010101'
 JOIN dbo.t_ICItem d ON d.FItemID=held.FItemID AND d.FDeleted=0
 JOIN dbo.t_Item u ON u.FItemID=d.FUnitID AND u.FItemClassID=7
 GROUP BY held.FItemID,held.FBatchNo,u.FName
 HAVING MIN(e.FQty*e.FAmount)>0 AND SUM(e.FQty)>0
 ORDER BY held.FItemID,held.FBatchNo,u.FName
 FOR JSON PATH`);

const cursorSchema = Schema.Struct({
	protocol: Schema.Literal('kingdee-purchase-lots-v1'),
	account: Schema.String,
	currency: Schema.String,
	fingerprint: snapshotFingerprint
});
const exact = Schema.String.check(Schema.isPattern(/^\d+(\.\d+)?$/));
const payloadSchema = Schema.fromJsonString(
	Schema.Array(
		Schema.Struct({
			product_code: Schema.String.check(Schema.isPattern(/^[1-9]\d*$/)),
			lot_number: Schema.String,
			unit: Schema.String,
			received_on: Schema.String,
			received_qty: exact,
			received_amount: exact
		})
	)
);
const invalid = (column: string, reason: string) => new SourceRowInvalid({ column, reason });

export const testStockLotCosts = (ctx: DatabaseContext, account: string) =>
	readChangedSnapshot(ctx, lotCosts, account, '', true);

export const readStockLotCosts = Effect.fnUntraced(function* (
	instance: InstanceId<'kingdee'>,
	cursor: Json | null,
	ctx: SyncCtx<'kingdee'>,
	/** Nothing was written here since the last read: the ledger check stands. */
	unchanged: boolean
) {
	if (!ctx.configuration.stockLotCostAccount?.trim()) return { rows: [], cursor, more: false };
	const account = kingdeeStockLotCostAccount(ctx.configuration);
	if (account === null)
		return yield* new SourceUnavailable({
			reason: 'Purchase lot costs require a verified account identity'
		});
	const denomination = yield* checked(() => currency(ctx.configuration.baseCurrency));
	const prior =
		cursor === null ? null : yield* checked(() => Schema.decodeUnknownSync(cursorSchema)(cursor));
	if (prior && (prior.account !== account || prior.currency !== denomination))
		return yield* invalid(
			'$cursor',
			'The verified purchase lot account or currency changed. Review its snapshot before resetting.'
		);
	if (!unchanged || !prior) {
		const { sys_integration: ledgers } = yield* ctx.query({
			sys_integration: { where: { integration: { eq: 'kingdee' } }, fields: ['configuration'] }
		});
		if (
			ledgers.rows.some(
				(row) => row.id !== instance && kingdeeStockLotCostAccount(row.configuration) === account
			)
		)
			return yield* new SourceUnavailable({
				reason: 'Enable purchase lot costs on one ledger per account set'
			});
	}
	const current = yield* readChangedSnapshot(ctx, lotCosts, account, prior?.fingerprint ?? '');
	const checkpoint = {
		protocol: 'kingdee-purchase-lots-v1' as const,
		account,
		currency: denomination,
		fingerprint: current.fingerprint
	};
	const header = { $id: 'purchase-lots', observed_at: current.observed_at };
	const payload = current.entries;
	// an unchanged payload: the committed header stands (freshness is the feed's health)
	if (payload === null) return { rows: [], cursor: checkpoint, more: false };
	const entries = yield* checked(() => {
		const rows = Schema.decodeUnknownSync(payloadSchema)(payload);
		if (rows.length > 10000)
			throw invalid('ICStockBillEntry', 'The purchase lot snapshot exceeds its row bound');
		const seen = new Set<string>();
		return rows.map((row) => {
			const lot_number = row.lot_number.trim();
			const unit = row.unit.trim();
			const key = JSON.stringify([row.product_code, lot_number]);
			const received = BigDecimal.fromStringUnsafe(row.received_qty);
			const amount = BigDecimal.fromStringUnsafe(row.received_amount);
			if (
				!lot_number ||
				!unit ||
				!BigDecimal.isPositive(received) ||
				!BigDecimal.isPositive(amount) ||
				seen.has(key)
			)
				throw invalid(
					'ICStockBillEntry',
					'The purchase lot has an invalid quantity, cost or identity'
				);
			seen.add(key);
			return {
				product_code: row.product_code,
				lot_number,
				unit,
				received_on: PlainDate(row.received_on),
				received_qty: new Intl.NumberFormat('en', {
					useGrouping: false,
					minimumFractionDigits: Math.max(0, received.scale),
					maximumFractionDigits: Math.max(0, received.scale)
				}).format(numeric(BigDecimal.format(received))),
				unit_cost: new Intl.NumberFormat('en', {
					useGrouping: false,
					minimumFractionDigits: 10,
					maximumFractionDigits: 10
				}).format(
					numeric(
						BigDecimal.format(
							BigDecimal.scale(
								BigDecimal.round(BigDecimal.divideUnsafe(amount, received), { scale: 10 }),
								10
							)
						)
					)
				)
			};
		});
	});
	return {
		rows: [{ ...header, currency: denomination, entries }],
		cursor: checkpoint,
		more: false
	};
});
