// What is in stock at the end of each day, by Kingdee's own documents.
//
// Kingdee's books go by the date written on a document, not by the day it was audited: one audited today may be dated
// weeks ago, or days ahead, and the stock moves at once either way. So a day that has passed can still change, and the
// stock now is not yet today's where a document is dated ahead. Each read works every day out anew: what is in stock now,
// less every audited document dated after that day. Whatever was added, dated back, dated ahead, undone or deleted since
// the last read is in that sum, and only the days that come out different are written.
//
// Which days: every day of the stock month Kingdee still has open, and never fewer than the last `BOOK_DAYS`. Kingdee
// takes no document dated in a month it has closed, so a day before that is final, and it is Kingdee that says so, not a
// number of days here. A month that is opened again is worked out again.
//
// How they are kept: a pool holding goods has a row on the day each month opens, and after it only on the days that end
// other than the day before. So any day is read from its own month alone, and neither a page nor this read ever needs
// more than the months it is about, however many years of days there are. `docs/0008-proof.lean`, parts 4 and 5, prove
// that a day then says what Kingdee's books say of it.
import {
	PlainDate,
	sha256_hex,
	type Id,
	type InstanceId,
	type Json,
	type SyncCtx
} from '@norbital-ai/fuselage';
import { BigDecimal, Effect, Option, Schema } from 'effect';
import { firstOfMonth } from '../../service/period/+service.js';
import { BOOK_DAYS } from '../../service/projection/+service.js';
import { fixedQty3, regionKeyOf } from '../../service/quantities/+service.js';
import { momentStatement, readChangedSnapshot, snapshotFingerprint } from './changed-snapshot.js';
import { kingdeeStockAvailabilityAccount } from './configuration.js';
import { checked } from './order-source.js';
import { SourceRowInvalid, SourceUnavailable, type DatabaseContext } from './polling.js';
import { openStockMonth } from './sql.js';

const PAGE_ROWS = 999;
const ZERO = BigDecimal.fromBigInt(0n);

// The day Kingdee's open stock month began (`opens`), and under `entries` what is in stock now (no `moved_on`) and what
// each audited document moved on the day it is dated, from that day or from `BOOK_DAYS` back, whichever is earlier:
// receipts (1, 10) in, deliveries (21) and other issues (29) out, and a transfer (41) from one warehouse to another. A red
// document's quantity is negative. A document of any other type that moves a quantity is named, never guessed at.
const stockDays = momentStatement(`/* kingdee-stock-days */
 SELECT CONVERT(varchar(10),k.opens,23) AS opens,(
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
    AND h.FDate>=CASE WHEN k.opens<k.back THEN k.opens ELSE k.back END
  ) x
  LEFT JOIN dbo.t_ICItem d ON d.FItemID=x.item AND d.FDeleted=0
  LEFT JOIN dbo.t_Item u ON u.FItemID=d.FUnitID AND u.FItemClassID=7
  WHERE @probe=0
  GROUP BY x.item,x.warehouse,u.FName,x.moved_on
  ORDER BY x.item,x.warehouse,x.moved_on
  FOR JSON PATH) AS entries
 FROM (SELECT ${openStockMonth} AS opens,DATEADD(day,-${BOOK_DAYS},CONVERT(datetime,CONVERT(date,GETDATE()))) AS back) k
 FOR JSON PATH,WITHOUT_ARRAY_WRAPPER`);

const day = Schema.String.check(Schema.isPattern(/^\d{4}-\d{2}-\d{2}$/));
const code = Schema.String.check(Schema.isPattern(/^[1-9]\d*$/));
const payloadSchema = Schema.fromJsonString(
	Schema.Struct({
		opens: Schema.optionalKey(day),
		entries: Schema.optionalKey(
			Schema.Array(
				Schema.Struct({
					product_code: code,
					warehouse_code: code,
					unit: Schema.optionalKey(Schema.String),
					moved_on: Schema.optionalKey(day),
					other_type: Schema.optionalKey(Schema.Number),
					quantity: Schema.String.check(Schema.isPattern(/^-?\d+\.\d{3}$/))
				})
			)
		)
	})
);
/**
 * What the last read found, and by which products and regions. It only spares a transfer: without it, on a later day, or
 * once a product or a warehouse has come or moved, everything is read.
 */
const cursorSchema = Schema.Struct({
	account: Schema.String,
	day,
	masters: Schema.String,
	fingerprint: snapshotFingerprint,
	page: Schema.optionalKey(Schema.Int)
});
const invalid = (column: string, reason: string) => new SourceRowInvalid({ column, reason });

/** Asks for no rows: it proves that the login may read the documents and the row versions. */
export const testStockDays = (ctx: DatabaseContext, account: string) =>
	readChangedSnapshot(ctx, stockDays, account, '', true);

/** One product in one region, as Kingdee holds it now and as its days are written so far. */
type Pool = {
	readonly now: BigDecimal.BigDecimal;
	/** What each audited document moved, on the day it is dated; one dated ahead too. */
	readonly moves: readonly { readonly on: PlainDate; readonly quantity: BigDecimal.BigDecimal }[];
	/** What its days say already, by day, from the day the month of the first day asked opens. */
	readonly written: ReadonlyMap<string, string>;
};
const NOTHING = fixedQty3(ZERO);
/**
 * The days of a pool that do not say yet what is in stock at their end, from `first` on. The day a month opens says
 * nothing held unless it has a row, so it gets one whenever something is. Any other passed day without a row says what
 * the one before it says, so one that ended the same gets none. From today on only the days around a document dated
 * ahead have one: its own, and the one before it, which says what is there until then (`datedAhead`).
 */
export function restatedDays(
	{ now, moves, written }: Pool,
	first: PlainDate,
	today: PlainDate
): readonly { readonly on_date: PlainDate; readonly closing_on_hand: string }[] {
	const later = [...moves].sort((a, b) => a.on.localeCompare(b.on));
	const passed = Array.from({ length: PlainDate.diffDays(today, first) }, (_, index) =>
		PlainDate.addDays(first, index)
	);
	const ahead = [
		...moves.flatMap(({ on }) => (on > today ? [on, PlainDate.addDays(on, -1)] : [])),
		...[...written.keys()].flatMap((on) => (on >= today ? [PlainDate.unsafe(on)] : []))
	];
	const days = [...passed, ...[...new Set(ahead)].sort()];
	let left = now;
	const closings = days.toReversed().map((on_date) => {
		for (let move = later.at(-1); move && move.on > on_date; move = later.at(-1)) {
			left = BigDecimal.subtract(left, move.quantity);
			later.pop();
		}
		return { on_date, closing_on_hand: fixedQty3(left) };
	});
	let before =
		[...written]
			.filter(([on]) => on < first && on.slice(0, 7) === first.slice(0, 7))
			.sort()
			.at(-1)?.[1] ?? NOTHING;
	return closings.reverse().filter(({ on_date, closing_on_hand }) => {
		const says =
			written.get(on_date) ??
			(on_date >= today ? undefined : on_date.endsWith('-01') ? NOTHING : before);
		before = closing_on_hand;
		return says !== closing_on_hand;
	});
}

/** Brings every day Kingdee can still change, and those ahead, to what its documents now say of it, pool by pool. */
export const readStockDays = Effect.fnUntraced(function* (
	instance: InstanceId<'kingdee'>,
	cursor: Json | null,
	ctx: SyncCtx<'kingdee'>,
	/** Nothing was written here since the last read: the products and warehouses it read stand. */
	unchanged: boolean
) {
	if (!ctx.configuration.stockAvailabilityAccount?.trim()) return { rows: [], cursor, more: false };
	const account = kingdeeStockAvailabilityAccount(ctx.configuration);
	if (account === null)
		return yield* new SourceUnavailable({
			reason: 'Stock availability requires a verified account identity'
		});
	const prior = Option.getOrNull(Schema.decodeUnknownOption(cursorSchema)(cursor));
	if (prior && prior.account !== account)
		return yield* invalid(
			'$cursor',
			'The verified stock account changed. Review its days before resetting.'
		);
	const readMasters = Effect.gen(function* () {
		const { products, warehouses } = yield* Effect.all(
			{
				products: ctx.query.products({
					name: 'row',
					where: { source: { eq: instance } },
					limit: 10_000
				}),
				warehouses: ctx.query.warehouses({
					name: 'row',
					where: { source: { eq: instance } },
					limit: 10_000
				})
			},
			{ concurrency: 'unbounded' }
		);
		return {
			productByCode: new Map(products.rows.map((row) => [row.external_code, row.id])),
			regionByCode: new Map(warehouses.rows.map((row) => [row.external_code, regionKeyOf(row)]))
		};
	});
	const paging = prior?.page !== undefined;
	const known = unchanged && prior && !paging ? null : yield* readMasters;
	const masters = known
		? sha256_hex(JSON.stringify([[...known.productByCode].sort(), [...known.regionByCode].sort()]))
		: (prior?.masters ?? '');
	const current = yield* readChangedSnapshot(
		ctx,
		stockDays,
		account,
		!paging && prior?.day === ctx.today && prior.masters === masters ? prior.fingerprint : ''
	);
	const payload = current.entries;
	if (payload === null) return { rows: [], cursor, more: false };
	const { opens, entries = [] } = yield* checked(() =>
		Schema.decodeUnknownSync(payloadSchema)(payload)
	);
	if (opens === undefined)
		return yield* invalid('t_SystemProfile', 'Kingdee does not say which stock month it has open');
	if (entries.length > 10_000)
		return yield* invalid('ICStockBillEntry', 'Closing stock exceeds its row bound');
	const other = entries.find((entry) => entry.other_type !== undefined)?.other_type;
	if (other !== undefined)
		return yield* invalid(
			'FTranType',
			`Stock moved on a document of type ${other}, whose direction has not been verified`
		);

	const back = PlainDate.addDays(ctx.today, -BOOK_DAYS);
	const first = opens < back ? PlainDate.unsafe(opens) : back;
	const { productByCode, regionByCode } = known ?? (yield* readMasters);
	const stored = yield* ctx.query.stock_balance_history({
		name: 'default',
		where: { source: { eq: instance }, on_date: { gte: firstOfMonth(first) } },
		limit: 10_000
	});
	if (stored.next)
		return yield* invalid(
			'stock_balance_history',
			`The days kept since ${first} exceed their row bound`
		);
	type Kept = {
		readonly product: Id<'products'>;
		readonly region_key: string;
		unit: string | null;
		now: BigDecimal.BigDecimal;
		readonly moves: { readonly on: PlainDate; readonly quantity: BigDecimal.BigDecimal }[];
		readonly stored: (typeof stored.rows)[number][];
	};
	const pools = new Map<string, Kept>();
	const poolOf = (product: Id<'products'>, region_key: string) => {
		const key = JSON.stringify([product, region_key]);
		const pool: Kept = pools.get(key) ?? {
			product,
			region_key,
			unit: null,
			now: ZERO,
			moves: [],
			stored: []
		};
		pools.set(key, pool);
		return pool;
	};
	for (const row of stored.rows) {
		const pool = poolOf(row.product, row.region_key);
		pool.unit = row.unit;
		pool.stored.push(row);
	}
	for (const entry of entries) {
		// a product or warehouse the masters have not brought yet has no row to show; once it comes, all is read again
		const product = productByCode.get(entry.product_code);
		const region = regionByCode.get(entry.warehouse_code);
		if (!product || !region) continue;
		const pool = poolOf(product, region);
		const quantity = BigDecimal.fromStringUnsafe(entry.quantity);
		pool.unit = entry.unit?.trim() || pool.unit;
		if (entry.moved_on === undefined) pool.now = BigDecimal.sum(pool.now, quantity);
		else pool.moves.push({ on: PlainDate.unsafe(entry.moved_on), quantity });
	}
	const rows = [...pools.values()].flatMap((pool) => {
		// a day written in another unit says nothing in this one
		const written = new Map(
			pool.stored.map((row) => [row.on_date, row.unit === pool.unit ? row.closing_on_hand : ''])
		);
		return restatedDays({ ...pool, written }, first, ctx.today).map((closed) => ({
			$id: JSON.stringify([pool.product, pool.region_key, closed.on_date]),
			product: pool.product,
			region_key: pool.region_key,
			...closed,
			unit: pool.unit
		}));
	});
	// what does not fit is found again at the next page: advancing `page` gives each page a strictly new cursor while
	// leaving the snapshot unsettled until the final page writes the remaining rows
	const more = rows.length > PAGE_ROWS;
	return {
		rows: rows.slice(0, PAGE_ROWS),
		cursor: more
			? {
					account,
					day: ctx.today,
					masters,
					fingerprint: current.fingerprint,
					page: (prior?.page ?? 0) + 1
				}
			: { account, day: ctx.today, masters, fingerprint: current.fingerprint },
		more
	};
});
