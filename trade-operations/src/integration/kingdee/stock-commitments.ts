import { BigDecimal, Effect, Schema } from 'effect';
import type { InstanceId, SyncCtx, Json } from '@norbital-ai/fuselage';
import { sha256Hex, numeric } from '../../lib/commercial.js';
import { kingdeeStockAvailabilityAccount } from './configuration.js';
import { checked } from './order-source.js';
import { SourceRowInvalid, SourceUnavailable, type DatabaseContext } from './polling.js';
import { readChangedSnapshot, snapshotFingerprint, snapshotStatement } from './changed-snapshot.js';

// An open line's balance is Kingdee's own: ordered less shipped (or received), in the base unit, net of red returns.
const openLines = (direction: 'out' | 'in', order: string, archive: string) => `
 SELECT o.FBrNo AS branch, CONVERT(varchar(20),o.FInterID) AS fid, '${direction}' AS direction,
  CONVERT(varchar(20),e.FItemID) AS item, u.FName AS unit,
  CONVERT(varchar(100),CONVERT(decimal(38,3),SUM(e.FQty-ISNULL(e.FStockQty,0)))) AS quantity
 FROM dbo.${order} o
 JOIN dbo.${order}Entry e ON e.FBrNO=o.FBrNo AND e.FInterID=o.FInterID
 LEFT JOIN dbo.t_ICItem d ON d.FItemID=e.FItemID
 LEFT JOIN dbo.t_Item u ON u.FItemID=d.FUnitID AND u.FItemClassID=7
 WHERE @probe=0 AND o.FCancellation=0 AND o.FStatus IN (0,1,2)
  AND ISNULL(o.FClosed,0)=0${archive} AND ISNULL(e.FMrpClosed,0)=0
  AND e.FQty-ISNULL(e.FStockQty,0)>0
 GROUP BY o.FBrNo,o.FInterID,e.FItemID,u.FName`;
const stockCommitments = snapshotStatement(`/* kingdee-stock-commitments */
 SELECT TOP (10001) x.branch,x.fid,x.direction,x.item,x.unit,x.quantity FROM (
 ${openLines('out', 'SEOrder', ' AND ISNULL(o.FChangeMark,0)=0')}
 UNION ALL
 ${openLines('in', 'POOrder', '')}
 ) x ORDER BY x.direction,x.branch,x.fid,x.item,x.unit
 FOR JSON PATH`);

const cursorSchema = Schema.Struct({
	protocol: Schema.Literal('kingdee-open-stock-v2'),
	account: Schema.String,
	warehouseDigest: Schema.String,
	fingerprint: snapshotFingerprint
});
const entriesSchema = Schema.fromJsonString(
	Schema.Array(
		Schema.Struct({
			branch: Schema.String,
			fid: Schema.String.check(Schema.isPattern(/^[1-9]\d*$/)),
			direction: Schema.Literals(['out', 'in']),
			item: Schema.String.check(Schema.isPattern(/^[1-9]\d*$/)),
			unit: Schema.optionalKey(Schema.String),
			quantity: Schema.String.check(Schema.isPattern(/^\d+\.\d{3}$/))
		})
	)
);
const invalid = (column: string, reason: string) => new SourceRowInvalid({ column, reason });

export const testStockCommitments = (ctx: DatabaseContext, account: string) =>
	readChangedSnapshot(ctx, stockCommitments, account, '', true);

export const readStockCommitments = Effect.fnUntraced(function* (
	instance: InstanceId<'kingdee'>,
	cursor: Json | null,
	ctx: SyncCtx<'kingdee'>,
	/** Nothing was written here since the last read: the orders' warehouses it hashed and the ledger check stand. */
	unchanged: boolean
) {
	if (!ctx.configuration.stockAvailabilityAccount?.trim()) return { rows: [], cursor, more: false };
	const account = kingdeeStockAvailabilityAccount(ctx.configuration);
	if (account === null)
		return yield* new SourceUnavailable({
			reason: 'Stock availability requires a verified account identity'
		});
	const prior =
		cursor === null ? null : yield* checked(() => Schema.decodeUnknownSync(cursorSchema)(cursor));
	if (prior && prior.account !== account)
		return yield* invalid(
			'$cursor',
			'The verified stock account changed. Review its snapshot before resetting.'
		);
	const local = Effect.gen(function* () {
		const { sys_integration: ledgers, orders } = yield* ctx.query({
			sys_integration: { where: { integration: { eq: 'kingdee' } }, fields: ['configuration'] },
			orders: {
				where: { ledger: { eq: instance } },
				fields: ['kingdee', 'warehouse', 'direction']
			}
		});
		if (
			ledgers.rows.some(
				(ledger) =>
					ledger.id !== instance &&
					kingdeeStockAvailabilityAccount(ledger.configuration) === account
			)
		)
			return yield* new SourceUnavailable({
				reason: 'Enable stock availability on one ledger per account set'
			});
		const warehouses = new Map<string, string | null>();
		for (const order of orders.rows) {
			if (!order.kingdee) continue;
			const key = JSON.stringify([
				ctx.configuration.branchNo,
				order.direction === 'sales' ? 'out' : 'in',
				order.kingdee.fid
			]);
			warehouses.set(key, warehouses.has(key) ? null : order.warehouse);
		}
		return { warehouses, digest: yield* sha256Hex(JSON.stringify([...warehouses].sort())) };
	});
	const known = unchanged && prior ? null : yield* local;
	const warehouseDigest = known?.digest ?? prior?.warehouseDigest ?? '';
	const current = yield* readChangedSnapshot(
		ctx,
		stockCommitments,
		account,
		prior?.warehouseDigest === warehouseDigest ? prior.fingerprint : ''
	);
	const checkpoint = {
		protocol: 'kingdee-open-stock-v2' as const,
		account,
		warehouseDigest,
		fingerprint: current.fingerprint
	};
	// an unchanged payload comes back without its entries: the committed header stands (freshness is the feed's health)
	if (current.entries === null) return { rows: [], cursor: checkpoint, more: false };
	const { warehouses } = known ?? (yield* local);
	const header = { $id: 'open-stock', observed_at: current.observed_at };
	const payload = current.entries;
	const entries = yield* checked(() => {
		const rows = Schema.decodeUnknownSync(entriesSchema)(payload);
		if (rows.length > 10000)
			throw invalid('SEOrderEntry', 'The open order snapshot exceeds its row bound');
		const totals = new Map<
			string,
			{
				direction: 'out' | 'in';
				product_code: string;
				warehouse: string | null;
				unit: string | null;
				quantity: BigDecimal.BigDecimal;
			}
		>();
		for (const row of rows) {
			const quantity = BigDecimal.fromStringUnsafe(row.quantity);
			if (BigDecimal.isZero(quantity)) continue;
			const warehouse =
				warehouses.get(JSON.stringify([row.branch, row.direction, row.fid])) ?? null;
			const unit = row.unit?.trim() || null;
			const key = JSON.stringify([row.direction, row.item, warehouse, unit]);
			const previous = totals.get(key);
			if (previous) previous.quantity = BigDecimal.sum(previous.quantity, quantity);
			else
				totals.set(key, {
					direction: row.direction,
					product_code: row.item,
					warehouse,
					unit,
					quantity
				});
		}
		return [...totals.values()].map((entry) => ({
			...entry,
			quantity: new Intl.NumberFormat('en', {
				useGrouping: false,
				minimumFractionDigits: Math.max(0, entry.quantity.scale),
				maximumFractionDigits: Math.max(0, entry.quantity.scale)
			}).format(numeric(BigDecimal.format(entry.quantity)))
		}));
	});
	return { rows: [{ ...header, entries }], cursor: checkpoint, more: false };
});
