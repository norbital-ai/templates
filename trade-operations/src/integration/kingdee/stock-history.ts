import { BigDecimal, Effect, Schema } from 'effect';
import {
	PlainDate,
	type Id,
	type InstanceId,
	type Json,
	type SyncCtx
} from '@norbital-ai/fuselage';
import { addDays, fixedQty3, poolKey, regionKeyOf } from '../../lib/stock-on-hand.js';
import { kingdeeStockAvailabilityAccount } from './configuration.js';
import { readChangedSnapshot, snapshotFingerprint, snapshotStatement } from './changed-snapshot.js';
import { checked } from './order-source.js';
import { SourceRowInvalid, SourceUnavailable, type DatabaseContext } from './polling.js';

/** How far back the past is rebuilt: a document is checked up to a month after the day it is dated. */
const PAST_DAYS = 31;
const PAGE_ROWS = 999;
const ZERO = BigDecimal.fromBigInt(0n);

// What is in stock now (no `moved_on`), and what each audited document moved on the day it is dated: receipts (1, 10)
// in, deliveries (21) and other issues (29) out, and a transfer (41) from one warehouse to another. A red document's
// quantity is negative. A document of any other type that moves a quantity is named, never guessed at.
const stockHistory = snapshotStatement(`/* kingdee-stock-history */
 SELECT TOP (10001) CONVERT(varchar(20),x.item) AS product_code,CONVERT(varchar(20),x.warehouse) AS warehouse_code,
  u.FName AS unit,x.moved_on,MAX(x.other) AS other_type,
  CONVERT(varchar(100),CONVERT(decimal(38,3),SUM(x.quantity))) AS quantity
 FROM (
  SELECT i.FItemID AS item,i.FStockID AS warehouse,CONVERT(varchar(10),NULL) AS moved_on,i.FQty AS quantity,CONVERT(int,NULL) AS other
  FROM dbo.ICInventory i WHERE i.FQty<>0
  UNION ALL
  SELECT e.FItemID,s.warehouse,CONVERT(varchar(10),h.FDate,23),s.direction*e.FQty,
   CASE WHEN h.FTranType IN (1,10,21,29,41) THEN NULL ELSE h.FTranType END
  FROM dbo.ICStockBill h JOIN dbo.ICStockBillEntry e ON e.FInterID=h.FInterID
  CROSS APPLY (
   SELECT e.FDCStockID AS warehouse,CASE WHEN h.FTranType IN (21,29) THEN -1 ELSE 1 END AS direction
   UNION ALL SELECT e.FSCStockID,-1 WHERE h.FTranType=41
  ) s
  WHERE h.FCancellation=0 AND h.FCheckerID>0 AND e.FQty<>0
   AND h.FDate>=DATEADD(day,-${PAST_DAYS + 1},CONVERT(date,GETDATE()))
 ) x
 LEFT JOIN dbo.t_ICItem d ON d.FItemID=x.item AND d.FDeleted=0
 LEFT JOIN dbo.t_Item u ON u.FItemID=d.FUnitID AND u.FItemClassID=7
 WHERE @probe=0
 GROUP BY x.item,x.warehouse,u.FName,x.moved_on
 ORDER BY x.item,x.warehouse,x.moved_on
 FOR JSON PATH`);

const cursorSchema = Schema.Struct({
	protocol: Schema.Literal('kingdee-stock-history-v1'),
	account: Schema.String,
	/** The day it was last read in full: yesterday's closing is known only once the day is over. */
	day: Schema.String,
	fingerprint: Schema.Union([snapshotFingerprint, Schema.Literal('')])
});
const code = Schema.String.check(Schema.isPattern(/^[1-9]\d*$/));
const payloadSchema = Schema.fromJsonString(
	Schema.Array(
		Schema.Struct({
			product_code: code,
			warehouse_code: code,
			unit: Schema.optionalKey(Schema.String),
			moved_on: Schema.optionalKey(Schema.String.check(Schema.isPattern(/^\d{4}-\d{2}-\d{2}$/))),
			other_type: Schema.optionalKey(Schema.Number),
			quantity: Schema.String.check(Schema.isPattern(/^-?\d+\.\d{3}$/))
		})
	)
);
const invalid = (column: string, reason: string) => new SourceRowInvalid({ column, reason });

export const testStockHistory = (ctx: DatabaseContext, account: string) =>
	readChangedSnapshot(ctx, stockHistory, account, '', true);

type Balance = { readonly on_date: PlainDate; readonly closing_on_hand: string };
/**
 * The closing stock of each day asked for, walked back from what is in stock now: a day's closing is today's stock
 * less everything that moved after it.
 */
export const closingsOf = (
	now: BigDecimal.BigDecimal,
	moves: readonly { readonly on: string; readonly quantity: BigDecimal.BigDecimal }[],
	days: Iterable<PlainDate>
): readonly Balance[] =>
	[...new Set(days)].sort().map((on_date) => ({
		on_date,
		closing_on_hand: fixedQty3(
			moves.reduce(
				(left, move) => (move.on > on_date ? BigDecimal.subtract(left, move.quantity) : left),
				now
			)
		)
	}));

/**
 * Each product's closing stock per warehouse region for the last month, from Kingdee's own documents. A document dated
 * in the past corrects the days after it. Only days that differ from what is stored are written.
 */
export const readStockHistory = Effect.fnUntraced(function* (
	instance: InstanceId<'kingdee'>,
	cursor: Json | null,
	ctx: SyncCtx<'kingdee'>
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
			'The verified stock account changed. Review its history before resetting.'
		);
	const current = yield* readChangedSnapshot(
		ctx,
		stockHistory,
		account,
		prior?.day === ctx.today ? prior.fingerprint : ''
	);
	const checkpoint = (fingerprint: string) => ({
		protocol: 'kingdee-stock-history-v1' as const,
		account,
		day: ctx.today,
		fingerprint
	});
	const payload = current.entries;
	if (payload === null) return { rows: [], cursor: checkpoint(current.fingerprint), more: false };
	const entries = yield* checked(() => Schema.decodeUnknownSync(payloadSchema)(payload));
	if (entries.length > 10_000)
		return yield* invalid('ICStockBillEntry', 'The stock history exceeds its row bound');
	const other = entries.find((entry) => entry.other_type !== undefined)?.other_type;
	if (other !== undefined)
		return yield* invalid(
			'FTranType',
			`Stock moved on a document of type ${other}, whose direction has not been verified`
		);

	const start = addDays(ctx.today, -PAST_DAYS);
	const {
		products,
		warehouses,
		stock_balance_history: stored
	} = yield* ctx.query({
		products: {
			where: { source: { eq: instance } },
			fields: ['external_code'],
			limit: 10_000
		},
		warehouses: {
			where: { source: { eq: instance } },
			fields: ['external_code', 'group_code'],
			limit: 10_000
		},
		stock_balance_history: {
			where: { source: { eq: instance }, on_date: { gte: start, lt: ctx.today } },
			fields: ['product', 'region_key', 'on_date', 'closing_on_hand', 'unit'],
			limit: 10_000
		}
	});
	const { stock_balance_history: first } = yield* ctx.query({
		stock_balance_history: {
			where: { source: { eq: instance } },
			aggregate: { by: ['product', 'region_key'], min: ['on_date'] },
			limit: 10_000
		}
	});
	const productByCode = new Map(products.rows.map((row) => [row.external_code, row.id]));
	const regionByCode = new Map(warehouses.rows.map((row) => [row.external_code, regionKeyOf(row)]));
	type Pool = {
		readonly product: Id<'products'>;
		readonly region_key: string;
		unit: string | null;
		now: BigDecimal.BigDecimal;
		readonly moves: { readonly on: string; readonly quantity: BigDecimal.BigDecimal }[];
		readonly stored: Map<string, { readonly closing: string; readonly unit: string | null }>;
	};
	const pools = new Map<string, Pool>();
	const poolOf = (product: Id<'products'>, region_key: string) => {
		const key = poolKey(instance, product, region_key);
		const pool: Pool = pools.get(key) ?? {
			product,
			region_key,
			unit: null,
			now: ZERO,
			moves: [],
			stored: new Map()
		};
		pools.set(key, pool);
		return pool;
	};
	for (const entry of entries) {
		// a product or warehouse the masters have not brought yet has no row to show: it is read again tomorrow
		const product = productByCode.get(entry.product_code);
		const region = regionByCode.get(entry.warehouse_code);
		if (!product || !region) continue;
		const pool = poolOf(product, region);
		const quantity = BigDecimal.fromStringUnsafe(entry.quantity);
		pool.unit ??= entry.unit?.trim() || null;
		if (entry.moved_on === undefined) pool.now = BigDecimal.sum(pool.now, quantity);
		else pool.moves.push({ on: entry.moved_on, quantity });
	}
	for (const row of stored.rows)
		poolOf(row.product, row.region_key).stored.set(row.on_date, {
			closing: row.closing_on_hand,
			unit: row.unit
		});
	const begun = new Set(
		first.rows.flatMap(({ key, min }) =>
			min?.on_date && min.on_date <= start ? [poolKey(instance, key.product, key.region_key)] : []
		)
	);
	const rows = [...pools].flatMap(([key, pool]) =>
		closingsOf(pool.now, pool.moves, [
			// balances carry forward, so each product needs one at or before the first day
			...(begun.has(key) ? [] : [start]),
			...pool.moves.flatMap(({ on }) => {
				const day = PlainDate.parse(on);
				return day && day > start && day < ctx.today ? [day] : [];
			}),
			...[...pool.stored.keys()].map((day) => PlainDate.unsafe(day))
		]).flatMap((balance) => {
			const known = pool.stored.get(balance.on_date);
			const unit = pool.unit ?? known?.unit ?? null;
			return known &&
				known.unit === unit &&
				BigDecimal.equals(
					BigDecimal.fromStringUnsafe(known.closing),
					BigDecimal.fromStringUnsafe(balance.closing_on_hand)
				)
				? []
				: [
						{
							$id: JSON.stringify([pool.product, pool.region_key, balance.on_date]),
							product: pool.product,
							region_key: pool.region_key,
							...balance,
							unit
						}
					];
		})
	);
	// what does not fit is found again: only days that still differ are written
	const more = rows.length > PAGE_ROWS;
	return {
		rows: rows.slice(0, PAGE_ROWS),
		cursor: checkpoint(more ? '' : current.fingerprint),
		more
	};
});
