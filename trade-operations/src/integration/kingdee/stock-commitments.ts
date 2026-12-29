import { BigDecimal, Effect, Schema } from 'effect';
import {
	sha256_hex,
	type InstanceId,
	type Json,
	type Row,
	type SyncCtx
} from '@norbital-ai/fuselage';
import { kingdeeStockAvailabilityAccount } from './configuration.js';
import { checked, inChunks } from './order-source.js';
import {
	formatDecimal,
	SourceRowInvalid,
	SourceUnavailable,
	type DatabaseContext
} from './polling.js';
import { readChangedSnapshot, snapshotFingerprint, snapshotStatement } from './changed-snapshot.js';

// An open line's balance is Kingdee's own: ordered less shipped (or received), in the base unit, net of red returns.
const openLines = (direction: 'out' | 'in', order: string) => `
 SELECT o.FBrNo AS branch, CONVERT(varchar(20),o.FInterID) AS fid, o.FBillNo AS reference, '${direction}' AS direction,
  CONVERT(varchar(20),e.FItemID) AS item, u.FName AS unit,
  CONVERT(varchar(10),e.FDate,23) AS delivery_on,
  CONVERT(varchar(100),CONVERT(decimal(38,3),SUM(e.FQty-ISNULL(e.FStockQty,0)))) AS quantity
 FROM dbo.${order} o
 JOIN dbo.${order}Entry e ON e.FBrNO=o.FBrNo AND e.FInterID=o.FInterID
 LEFT JOIN dbo.t_ICItem d ON d.FItemID=e.FItemID
 LEFT JOIN dbo.t_Item u ON u.FItemID=d.FUnitID AND u.FItemClassID=7
 WHERE @probe=0 AND o.FCancellation=0 AND o.FStatus IN (0,1,2)
  AND ISNULL(o.FClosed,0)=0 AND ISNULL(o.FChangeMark,0)=0 AND ISNULL(e.FMrpClosed,0)=0
  AND e.FQty-ISNULL(e.FStockQty,0)>0
 GROUP BY o.FBrNo,o.FInterID,o.FBillNo,e.FItemID,u.FName,CONVERT(varchar(10),e.FDate,23)`;
const stockCommitments = snapshotStatement(`/* kingdee-stock-commitments */
 SELECT TOP (10001) x.branch,x.fid,x.reference,x.direction,x.item,x.unit,x.delivery_on,x.quantity FROM (
 ${openLines('out', 'SEOrder')}
 UNION ALL
 ${openLines('in', 'POOrder')}
 ) x ORDER BY x.direction,x.branch,x.fid,x.item,x.unit,x.delivery_on
 FOR JSON PATH`);

const cursorSchema = Schema.Struct({
	protocol: Schema.Literal('kingdee-open-stock-v4'),
	account: Schema.String,
	warehouseDigest: Schema.String,
	fingerprint: snapshotFingerprint,
	ordersWatermark: Schema.optionalKey(Schema.String)
});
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
		cursor === null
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
		const { sys_integration: ledgers, orders: orderAgg } = yield* Effect.all(
			{
				sys_integration: ctx.query.sys_integration({
					name: 'default',
					where: { integration: { eq: 'kingdee' } }
				}),
				orders: ctx.query.orders({
					name: 'placement',
					where: {
						ledger: { eq: instance },
						kingdee_fid: { is_null: false },
						or: [{ active: { eq: true } }, { archived: { eq: true } }]
					},
					aggregate: { count: true, max: ['updated_at'] }
				})
			},
			{ concurrency: 'unbounded' }
		);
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
	type Placed = Pick<Row<'orders'>, 'id' | 'kingdee_fid' | 'warehouse' | 'direction' | 'archived'>;
	// each Kingdee order's warehouse, keyed as the snapshot names it; one held by two orders has none. Archiving only takes
	// an order off the lists here: while Kingdee holds it open it counts still, as one of Kingdee's own
	const placements = (orders: readonly Placed[]) => {
		const warehouses = new Map<string, { warehouse: string | null; orderId: string | null }>();
		for (const order of orders) {
			if (!order.kingdee_fid) continue;
			const key = JSON.stringify([
				ctx.configuration.branchNo,
				order.direction === 'sales' ? 'out' : 'in',
				order.kingdee_fid
			]);
			warehouses.set(
				key,
				warehouses.has(key)
					? { warehouse: null, orderId: null }
					: { warehouse: order.warehouse, orderId: order.archived ? null : order.id }
			);
		}
		return warehouses;
	};
	// the digest covers every open or archived Kingdee order of the ledger (closed/voided orders cannot appear in the open
	// Kingdee snapshot, and any reopened order changes Kingdee's snapshot fingerprint and is resolved by `kingdee_fid`)
	const loadWarehouses = Effect.gen(function* () {
		const orders: Placed[] = [];
		yield* ctx.query.orders(
			{
				name: 'placement',
				omit: ['ledger', 'active'],
				where: {
					ledger: { eq: instance },
					kingdee_fid: { is_null: false },
					or: [{ active: { eq: true } }, { archived: { eq: true } }]
				},
				limit: 1000
			},
			function* (batch) {
				orders.push(...batch);
			}
		);
		const warehouses = placements(orders);
		return {
			warehouses,
			digest: sha256_hex(JSON.stringify(['summary_v2', ...[...warehouses].sort()]))
		};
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
				ctx.query.orders({
					name: 'placement',
					omit: ['ledger', 'active'],
					where: { ledger: { eq: instance }, kingdee_fid: { in: fids } },
					limit: 10_000
				})
			)).flatMap(({ rows }) => rows)
		);
	const header = { $id: 'open-stock', observed_at: current.observed_at };
	const { entries, summary_entries } = yield* checked(() => {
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
		const summaryTotals = new Map<
			string,
			{
				direction: 'out' | 'in';
				product_code: string;
				warehouse: string | null;
				unit: string | null;
				delivery_on: string | null;
				quantity: BigDecimal.BigDecimal;
				order_keys: Set<string>;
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

			if (orderId === null) {
				const sumKey = JSON.stringify([row.direction, row.item, warehouse, unit, deliveryOnRaw]);
				const existingSum = summaryTotals.get(sumKey);
				if (existingSum) {
					existingSum.quantity = BigDecimal.sum(existingSum.quantity, quantity);
					existingSum.order_keys.add(`${row.branch}:${row.fid}`);
				} else {
					summaryTotals.set(sumKey, {
						direction: row.direction,
						product_code: row.item,
						warehouse,
						unit,
						delivery_on: deliveryOnRaw,
						quantity,
						order_keys: new Set([`${row.branch}:${row.fid}`])
					});
				}
			}
		}
		return {
			entries: [...totals.values()].map((entry) => ({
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
			})),
			summary_entries: [...summaryTotals.values()].map((entry) => ({
				direction: entry.direction,
				product_code: entry.product_code,
				warehouse: entry.warehouse,
				unit: entry.unit,
				...(entry.delivery_on ? { delivery_on: entry.delivery_on } : {}),
				quantity: formatDecimal(entry.quantity),
				order_count: entry.order_keys.size
			}))
		};
	});
	return { rows: [{ ...header, entries, summary_entries }], cursor: checkpoint, more: false };
});
