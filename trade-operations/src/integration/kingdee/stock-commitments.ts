import { BigDecimal, Effect, Schema } from 'effect';
import {
	sha256_hex,
	type InstanceId,
	type Json,
	type Row,
	type SyncCtx
} from '@norbital-ai/fuselage';
import { numeric } from '../../lib/commercial.js';
import { kingdeeStockAvailabilityAccount } from './configuration.js';
import { checked, inChunks } from './order-source.js';
import { SourceRowInvalid, SourceUnavailable, type DatabaseContext } from './polling.js';
import { readChangedSnapshot, snapshotFingerprint, snapshotStatement } from './changed-snapshot.js';

// An open line's balance is Kingdee's own: ordered less shipped (or received), in the base unit, net of red returns.
const openLines = (direction: 'out' | 'in', order: string, archive: string) => `
 SELECT o.FBrNo AS branch, CONVERT(varchar(20),o.FInterID) AS fid, o.FBillNo AS reference, '${direction}' AS direction,
  CONVERT(varchar(20),e.FItemID) AS item, u.FName AS unit,
  CONVERT(varchar(10),e.FDate,23) AS delivery_on,
  CONVERT(varchar(100),CONVERT(decimal(38,3),SUM(e.FQty-ISNULL(e.FStockQty,0)))) AS quantity
 FROM dbo.${order} o
 JOIN dbo.${order}Entry e ON e.FBrNO=o.FBrNo AND e.FInterID=o.FInterID
 LEFT JOIN dbo.t_ICItem d ON d.FItemID=e.FItemID
 LEFT JOIN dbo.t_Item u ON u.FItemID=d.FUnitID AND u.FItemClassID=7
 WHERE @probe=0 AND o.FCancellation=0 AND o.FStatus IN (0,1,2)
  AND ISNULL(o.FClosed,0)=0${archive} AND ISNULL(e.FMrpClosed,0)=0
  AND e.FQty-ISNULL(e.FStockQty,0)>0
 GROUP BY o.FBrNo,o.FInterID,o.FBillNo,e.FItemID,u.FName,CONVERT(varchar(10),e.FDate,23)`;
const stockCommitments = snapshotStatement(`/* kingdee-stock-commitments */
 SELECT TOP (10001) x.branch,x.fid,x.reference,x.direction,x.item,x.unit,x.delivery_on,x.quantity FROM (
 ${openLines('out', 'SEOrder', ' AND ISNULL(o.FChangeMark,0)=0')}
 UNION ALL
 ${openLines('in', 'POOrder', ' AND ISNULL(o.FChangeMark,0)=0')}
 ) x ORDER BY x.direction,x.branch,x.fid,x.item,x.unit,x.delivery_on
 FOR JSON PATH`);

const cursorSchema = Schema.Struct({
	protocol: Schema.Literal('kingdee-open-stock-v4'),
	account: Schema.String,
	warehouseDigest: Schema.String,
	fingerprint: snapshotFingerprint,
	ordersWatermark: Schema.optionalKey(Schema.String)
});
/** The bookmark before entries carried a delivery date: the same ledger's is read again in full, once. */
const isUndatedCursor = Schema.is(
	Schema.Struct({
		protocol: Schema.Literal('kingdee-open-stock-v3'),
		account: Schema.String
	})
);
const entriesSchema = Schema.fromJsonString(
	Schema.Array(
		Schema.Struct({
			branch: Schema.String,
			fid: Schema.String.check(Schema.isPattern(/^[1-9]\d*$/)),
			reference: Schema.optionalKey(Schema.String),
			direction: Schema.Literals(['out', 'in']),
			item: Schema.String.check(Schema.isPattern(/^[1-9]\d*$/)),
			unit: Schema.optionalKey(Schema.String),
			delivery_on: Schema.optionalKey(Schema.NullOr(Schema.String)),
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
		cursor === null || (isUndatedCursor(cursor) && cursor.account === account)
			? null
			: yield* Schema.decodeUnknownEffect(cursorSchema)(cursor).pipe(
					Effect.mapError((cause) => invalid('$cursor', String(cause)))
				);
	if (prior && prior.account !== account)
		return yield* invalid(
			'$cursor',
			'The verified stock account changed. Review its snapshot before resetting.'
		);
	const checkLedger = Effect.gen(function* () {
		const { sys_integration: ledgers, orders: orderAgg } = yield* ctx.query({
			sys_integration: { where: { integration: { eq: 'kingdee' } }, fields: ['configuration'] },
			orders: {
				where: { ledger: { eq: instance } },
				aggregate: { count: true, max: ['updated_at'] }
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
		return `${orderAgg.count ?? 0}:${orderAgg.max?.updated_at ?? ''}`;
	});
	type Placed = Pick<Row<'orders'>, 'id' | 'kingdee' | 'warehouse' | 'direction'>;
	// each Kingdee order's warehouse, keyed as the snapshot names it; one held by two orders has none
	const placements = (orders: readonly Placed[]) => {
		const warehouses = new Map<string, { warehouse: string | null; orderId: string | null }>();
		for (const order of orders) {
			if (!order.kingdee) continue;
			const key = JSON.stringify([
				ctx.configuration.branchNo,
				order.direction === 'sales' ? 'out' : 'in',
				order.kingdee.fid
			]);
			warehouses.set(
				key,
				warehouses.has(key)
					? { warehouse: null, orderId: null }
					: { warehouse: order.warehouse, orderId: order.id }
			);
		}
		return warehouses;
	};
	// the digest covers every Kingdee order of the ledger: a moved warehouse reads the snapshot again
	const loadWarehouses = Effect.gen(function* () {
		const orders: Placed[] = [];
		yield* ctx.query(
			{
				orders: {
					where: { ledger: { eq: instance }, kingdee: { is_null: false } },
					fields: ['kingdee', 'warehouse', 'direction'],
					limit: 1000
				}
			},
			function* (batch) {
				orders.push(...batch);
			}
		);
		const warehouses = placements(orders);
		return { warehouses, digest: sha256_hex(JSON.stringify([...warehouses].sort())) };
	});
	const ordersWatermark = unchanged && prior ? prior.ordersWatermark : yield* checkLedger;
	const ordersUnchanged =
		prior !== null &&
		(unchanged ||
			(prior.ordersWatermark !== undefined && prior.ordersWatermark === ordersWatermark));
	const known = ordersUnchanged ? null : yield* loadWarehouses;
	const warehouseDigest = known?.digest ?? prior?.warehouseDigest ?? '';
	const current = yield* readChangedSnapshot(
		ctx,
		stockCommitments,
		account,
		prior?.warehouseDigest === warehouseDigest ? prior.fingerprint : ''
	);
	const checkpoint = {
		protocol: 'kingdee-open-stock-v4' as const,
		account,
		warehouseDigest,
		fingerprint: current.fingerprint,
		...(ordersWatermark === undefined ? {} : { ordersWatermark })
	};
	// an unchanged payload comes back without its entries: the committed header stands (freshness is the feed's health)
	if (current.entries === null) return { rows: [], cursor: checkpoint, more: false };
	const payload = current.entries;
	const decoded = yield* checked(() => Schema.decodeUnknownSync(entriesSchema)(payload));
	// with the orders unchanged, only the orders the snapshot names are read
	const warehouses =
		known?.warehouses ??
		placements(
			(yield* Effect.forEach(inChunks([...new Set(decoded.map((row) => row.fid))]), (fids) =>
				ctx.query({
					orders: {
						where: { ledger: { eq: instance }, kingdee_fid: { in: fids } },
						fields: ['kingdee', 'warehouse', 'direction'],
						limit: 10_000
					}
				})
			)).flatMap(({ orders }) => orders.rows)
		);
	const header = { $id: 'open-stock', observed_at: current.observed_at };
	const formatDecimal = (value: BigDecimal.BigDecimal) =>
		new Intl.NumberFormat('en', {
			useGrouping: false,
			minimumFractionDigits: Math.max(0, value.scale),
			maximumFractionDigits: Math.max(0, value.scale)
		}).format(numeric(BigDecimal.format(value)));
	const entries = yield* checked(() => {
		const rows = decoded;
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
				orders: Map<
					string,
					{
						reference: string;
						order_id: string | null;
						delivery_on: string | null;
						quantity: BigDecimal.BigDecimal;
					}
				>;
			}
		>();
		for (const row of rows) {
			const quantity = BigDecimal.fromStringUnsafe(row.quantity);
			if (BigDecimal.isZero(quantity)) continue;
			const matched = warehouses.get(JSON.stringify([row.branch, row.direction, row.fid]));
			const warehouse = matched?.warehouse ?? null;
			const orderId = matched?.orderId ?? null;
			const reference = row.reference?.trim() || `#${row.fid}`;
			const unit = row.unit?.trim() || null;
			const key = JSON.stringify([row.direction, row.item, warehouse, unit]);
			let bucket = totals.get(key);
			if (bucket) bucket.quantity = BigDecimal.sum(bucket.quantity, quantity);
			else {
				bucket = {
					direction: row.direction,
					product_code: row.item,
					warehouse,
					unit,
					quantity,
					orders: new Map()
				};
				totals.set(key, bucket);
			}
			const deliveryOnRaw =
				row.delivery_on &&
				/^\d{4}-\d{2}-\d{2}$/.test(row.delivery_on) &&
				row.delivery_on > '1901-01-01'
					? row.delivery_on
					: null;
			const orderKey = `${row.branch}:${row.fid}:${deliveryOnRaw ?? ''}`;
			const existingOrder = bucket.orders.get(orderKey);
			if (existingOrder) existingOrder.quantity = BigDecimal.sum(existingOrder.quantity, quantity);
			else
				bucket.orders.set(orderKey, {
					reference,
					order_id: orderId,
					delivery_on: deliveryOnRaw,
					quantity
				});
		}
		return [...totals.values()].map((entry) => ({
			direction: entry.direction,
			product_code: entry.product_code,
			warehouse: entry.warehouse,
			unit: entry.unit,
			quantity: formatDecimal(entry.quantity),
			orders: [...entry.orders.values()]
				.sort((a, b) =>
					a.reference === b.reference
						? (a.delivery_on ?? '').localeCompare(b.delivery_on ?? '')
						: a.reference.localeCompare(b.reference)
				)
				.map((order) => ({
					reference: order.reference,
					order_id: order.order_id,
					...(order.delivery_on ? { delivery_on: order.delivery_on } : {}),
					quantity: formatDecimal(order.quantity)
				}))
		}));
	});
	return { rows: [{ ...header, entries }], cursor: checkpoint, more: false };
});
