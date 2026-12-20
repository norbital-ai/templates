import type { Id, InstanceId, PlainDate, WorkspaceQuery } from '@norbital-ai/fuselage';
import { BigDecimal, Effect, Schema } from 'effect';
import { formatQty, regionKeyOf } from '../../lib/quantities.js';
import { kingdeeLockTarget } from './configuration.js';
import { query, SourceRowInvalid, type DatabaseContext } from './polling.js';
import { requireWriteAccount } from './sql.js';

/**
 * Kingdee's own stock lock: so many base units of one lot in one warehouse, kept for one SO row. The Kingdee program
 * refuses a stock bill that would leave a lot below what is locked there, and lowers a lock when its own order ships.
 * This workspace writes each reservation as such rows, exactly as Kingdee's Lock function does, and adds nothing to
 * Kingdee's database.
 */
export type StockLock = {
	readonly order: string;
	readonly entry: string;
	readonly item: string;
	readonly warehouse: string;
	readonly place: string;
	readonly lot: string;
	readonly quantity: BigDecimal.BigDecimal;
};
/** One reservation to keep in Kingdee: an SO row, how much in that row's own unit, and its region's warehouses. */
export type Wanted = {
	readonly order: string;
	readonly entry: string;
	readonly quantity: string;
	readonly warehouses: readonly string[];
};

const Text = Schema.Union([Schema.String, Schema.Number]);
const Row = Schema.Struct({
	kind: Schema.Literals(['setting', 'entry', 'lot', 'lock']),
	order_id: Schema.NullOr(Text),
	entry_id: Schema.NullOr(Text),
	item_id: Schema.NullOr(Text),
	warehouse_id: Schema.NullOr(Text),
	place_id: Schema.NullOr(Text),
	lot: Schema.NullOr(Schema.String),
	quantity: Schema.NullOr(Text)
});
const SOURCE_ID = /^[1-9][0-9]{0,9}$/;
const escape = (value: string) =>
	value.replace(
		/[&<>"']/g,
		(character) =>
			({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[character] ??
			character
	);
const text = (value: string | number | null) => String(value ?? '').trim();
const decimal = (value: string | number | null) => BigDecimal.fromStringUnsafe(text(value) || '0');
const lockKey = (lock: Omit<StockLock, 'quantity'>) =>
	JSON.stringify([lock.order, lock.entry, lock.item, lock.warehouse, lock.place, lock.lot]);
const ZERO = BigDecimal.fromBigInt(0n);

/**
 * What Kingdee holds now: whether its lock is switched on, each wanted SO row's product and how many base units one of
 * its own units is, the lots of those products, and every lock on a sales order. One statement, one read.
 */
export const stockLocksReadSql = `/* kingdee-stock-locks-read */
SET NOCOUNT ON;
${requireWriteAccount}
DECLARE @xml xml=CAST(@document AS xml);
DECLARE @want TABLE(order_id int NOT NULL,entry_id int NOT NULL,PRIMARY KEY(order_id,entry_id));
INSERT INTO @want SELECT n.value('@order','int'),n.value('@entry','int') FROM @xml.nodes('/locks/lock') x(n);
SELECT 'setting' kind,NULL order_id,NULL entry_id,NULL item_id,NULL warehouse_id,NULL place_id,NULL lot,
 CONVERT(varchar(40),MAX(CASE WHEN FValue='1' THEN 1 ELSE 0 END)) quantity
 FROM dbo.t_SystemProfile WHERE FCategory='IC' AND FKey='UseLockStock'
UNION ALL
SELECT 'entry',CONVERT(varchar(20),e.FInterID),CONVERT(varchar(20),e.FEntryID),CONVERT(varchar(20),e.FItemID),NULL,NULL,NULL,
 CONVERT(varchar(40),CASE WHEN ISNULL(e.FAuxQty,0)=0 THEN 1 ELSE CAST(e.FQty AS decimal(28,10))/e.FAuxQty END)
 FROM @want w JOIN dbo.SEOrderEntry e ON e.FInterID=w.order_id AND e.FEntryID=w.entry_id
 JOIN dbo.SEOrder o ON o.FInterID=e.FInterID AND o.FBrNo=@branch AND ISNULL(o.FCancellation,0)=0
UNION ALL
SELECT 'lot',NULL,NULL,CONVERT(varchar(20),i.FItemID),CONVERT(varchar(20),i.FStockID),CONVERT(varchar(20),i.FStockPlaceID),i.FBatchNo,
 CONVERT(varchar(40),SUM(CAST(i.FQty AS decimal(28,10))))
 FROM dbo.ICInventory i WHERE i.FItemID IN (SELECT e.FItemID FROM @want w JOIN dbo.SEOrderEntry e ON e.FInterID=w.order_id AND e.FEntryID=w.entry_id)
 GROUP BY i.FItemID,i.FStockID,i.FStockPlaceID,i.FBatchNo HAVING SUM(i.FQty)>0
UNION ALL
SELECT 'lock',CONVERT(varchar(20),l.FInterID),CONVERT(varchar(20),l.FEntryID),CONVERT(varchar(20),l.FItemID),CONVERT(varchar(20),l.FStockID),
 CONVERT(varchar(20),l.FSPID),l.FBatchNo,CONVERT(varchar(40),CAST(l.FQty AS decimal(28,10)))
 FROM dbo.t_LockStock l WHERE l.FTranType=81;`;

/**
 * Makes Kingdee's sales-order locks the given set: rows to take off, rows to put or change. What is taken off or lowered
 * goes first, so it never stands in the way of a row that is raised. Each row put is checked
 * as Kingdee's own Lock function checks it, inside the one transaction: the lot must hold what is locked there already
 * and the new lock. A row that fails is left out and counted. The lock mark of every SO row touched follows its rows.
 */
export const stockLocksWriteSql = `/* kingdee-stock-locks-write */
SET XACT_ABORT ON;
SET NOCOUNT ON;
SET LOCK_TIMEOUT 5000;
${requireWriteAccount}
DECLARE @xml xml=CAST(@document AS xml);
DECLARE @rows TABLE(n int IDENTITY(1,1) PRIMARY KEY,remove bit NOT NULL,order_id int NOT NULL,entry_id int NOT NULL,item_id int NOT NULL,
 warehouse_id int NOT NULL,place_id int NOT NULL,lot nvarchar(255) NOT NULL,quantity decimal(28,10) NOT NULL);
INSERT INTO @rows(remove,order_id,entry_id,item_id,warehouse_id,place_id,lot,quantity)
 SELECT n.value('@remove','bit'),n.value('@order','int'),n.value('@entry','int'),n.value('@item','int'),n.value('@warehouse','int'),
  n.value('@place','int'),n.value('@lot','nvarchar(255)'),CAST(n.value('@quantity','varchar(40)') AS decimal(28,10))
 FROM @xml.nodes('/locks/lock') x(n);
DELETE l FROM dbo.t_LockStock l JOIN @rows r ON r.remove=1 AND l.FTranType=81 AND l.FInterID=r.order_id AND l.FEntryID=r.entry_id
 AND l.FItemID=r.item_id AND l.FStockID=r.warehouse_id AND l.FSPID=r.place_id AND l.FBatchNo=r.lot;
UPDATE l SET FQty=r.quantity,FOrgQty=r.quantity FROM dbo.t_LockStock l JOIN @rows r ON r.remove=0 AND l.FTranType=81 AND l.FInterID=r.order_id AND l.FEntryID=r.entry_id
 AND l.FItemID=r.item_id AND l.FStockID=r.warehouse_id AND l.FSPID=r.place_id AND l.FBatchNo=r.lot AND l.FQty>r.quantity;
DECLARE @n int,@refused int=0,@order int,@entry int,@item int,@warehouse int,@place int,@lot nvarchar(255),@quantity decimal(28,10);
SELECT @n=MIN(n) FROM @rows WHERE remove=0;
WHILE @n IS NOT NULL BEGIN
 SELECT @order=order_id,@entry=entry_id,@item=item_id,@warehouse=warehouse_id,@place=place_id,@lot=lot,@quantity=quantity FROM @rows WHERE n=@n;
 IF ISNULL((SELECT SUM(FQty) FROM dbo.ICInventory WITH (UPDLOCK,HOLDLOCK) WHERE FItemID=@item AND FStockID=@warehouse AND FStockPlaceID=@place AND FBatchNo=@lot),0)
  < @quantity+ISNULL((SELECT SUM(FQty) FROM dbo.t_LockStock WHERE FItemID=@item AND FStockID=@warehouse AND FSPID=@place AND FBatchNo=@lot
   AND NOT (FTranType=81 AND FInterID=@order AND FEntryID=@entry)),0)
  SET @refused=@refused+1;
 ELSE IF EXISTS(SELECT 1 FROM dbo.t_LockStock WHERE FTranType=81 AND FInterID=@order AND FEntryID=@entry AND FItemID=@item AND FStockID=@warehouse AND FSPID=@place AND FBatchNo=@lot)
  UPDATE dbo.t_LockStock SET FQty=@quantity,FOrgQty=@quantity WHERE FTranType=81 AND FInterID=@order AND FEntryID=@entry AND FItemID=@item
   AND FStockID=@warehouse AND FSPID=@place AND FBatchNo=@lot;
 ELSE
  INSERT INTO dbo.t_LockStock(FTranType,FInterID,FEntryID,FItemID,FStockID,FQty,FOrgQty,FSPID,FBatchNo)
   VALUES(81,@order,@entry,@item,@warehouse,@quantity,@quantity,@place,@lot);
 SELECT @n=MIN(n) FROM @rows WHERE remove=0 AND n>@n;
END;
UPDATE e SET FLockFlag=CASE WHEN EXISTS(SELECT 1 FROM dbo.t_LockStock l WHERE l.FTranType=81 AND l.FInterID=e.FInterID AND l.FEntryID=e.FEntryID AND l.FQty>0) THEN 1 ELSE 0 END
 FROM dbo.SEOrderEntry e WHERE EXISTS(SELECT 1 FROM @rows r WHERE r.order_id=e.FInterID AND r.entry_id=e.FEntryID);
SELECT @refused refused;`;

/**
 * The locks the reservations ask for, lot by lot, against what Kingdee holds. Each reservation takes the free part of
 * its region's lots in a fixed order, so the same stock and the same reservations always give the same rows. What no
 * lot of the region can hold is left unlocked and reported.
 */
export function planLocks(
	wanted: readonly Wanted[],
	held: {
		readonly entries: readonly {
			readonly order: string;
			readonly entry: string;
			readonly item: string;
			/** Base units in one of the SO row's own units. */
			readonly ratio: BigDecimal.BigDecimal;
		}[];
		readonly lots: readonly Omit<StockLock, 'order' | 'entry'>[];
		readonly locks: readonly StockLock[];
	}
) {
	const free = new Map(
		held.lots.map((lot) => [
			JSON.stringify([lot.item, lot.warehouse, lot.place, lot.lot]),
			lot.quantity
		])
	);
	const asked: StockLock[] = [];
	const unlocked: { readonly order: string; readonly entry: string }[] = [];
	for (const want of [...wanted].sort(
		(a, b) => a.order.localeCompare(b.order) || a.entry.localeCompare(b.entry)
	)) {
		const entry = held.entries.find(
			(candidate) => candidate.order === want.order && candidate.entry === want.entry
		);
		// an SO row Kingdee no longer holds, or has voided, keeps no lock
		if (!entry) continue;
		let left = BigDecimal.multiply(BigDecimal.fromStringUnsafe(want.quantity), entry.ratio);
		for (const lot of held.lots
			.filter((lot) => lot.item === entry.item && want.warehouses.includes(lot.warehouse))
			.sort(
				(a, b) =>
					a.lot.localeCompare(b.lot) ||
					a.warehouse.localeCompare(b.warehouse) ||
					a.place.localeCompare(b.place)
			)) {
			if (!BigDecimal.isPositive(left)) break;
			const key = JSON.stringify([lot.item, lot.warehouse, lot.place, lot.lot]);
			const there = free.get(key) ?? ZERO;
			const taken = BigDecimal.isLessThan(there, left) ? there : left;
			if (!BigDecimal.isPositive(taken)) continue;
			free.set(key, BigDecimal.subtract(there, taken));
			left = BigDecimal.subtract(left, taken);
			asked.push({
				order: want.order,
				entry: want.entry,
				item: lot.item,
				warehouse: lot.warehouse,
				place: lot.place,
				lot: lot.lot,
				quantity: taken
			});
		}
		if (BigDecimal.isPositive(left)) unlocked.push({ order: want.order, entry: want.entry });
	}
	const now = new Map(held.locks.map((lock) => [lockKey(lock), lock]));
	const then = new Set(asked.map(lockKey));
	return {
		put: asked.filter((lock) => {
			const was = now.get(lockKey(lock));
			return !was || !BigDecimal.equals(was.quantity, lock.quantity);
		}),
		remove: held.locks.filter((lock) => !then.has(lockKey(lock))),
		unlocked
	};
}

const document = (rows: readonly string[]) => `<locks>${rows.join('')}</locks>`;
type Target = { readonly account: string; readonly branch: string };

/**
 * Makes Kingdee's sales-order locks equal to the reservations given: one read of what Kingdee holds, and one write of
 * what differs. It answers whether Kingdee's lock is switched on, and how many reservations could not be locked in full.
 */
export const syncStockLocks = Effect.fnUntraced(function* (
	ctx: DatabaseContext,
	target: Target,
	wanted: readonly Wanted[]
) {
	const known = wanted.filter(
		(want) => SOURCE_ID.test(want.order) && SOURCE_ID.test(want.entry) && want.warehouses.length > 0
	);
	const rows = yield* Schema.decodeUnknownEffect(Schema.Array(Row))(
		yield* query(ctx, {
			op: 'call',
			procedure: { schema: 'sys', name: 'sp_executesql' },
			max_rows: 1000,
			arguments: {
				stmt: stockLocksReadSql,
				params: '@document nvarchar(max),@branch nvarchar(20),@write_account nvarchar(73)',
				document: document(
					known.map(({ order, entry }) => `<lock order="${order}" entry="${entry}"/>`)
				),
				branch: target.branch,
				write_account: target.account
			}
		})
	).pipe(
		Effect.mapError(
			(cause) => new SourceRowInvalid({ column: '$stock_locks', reason: String(cause) })
		)
	);
	const of = (kind: (typeof rows)[number]['kind']) => rows.filter((row) => row.kind === kind);
	const lot = (row: (typeof rows)[number]) => ({
		item: text(row.item_id),
		warehouse: text(row.warehouse_id),
		place: text(row.place_id),
		lot: row.lot ?? '',
		quantity: decimal(row.quantity)
	});
	const plan = planLocks(known, {
		entries: of('entry').map((row) => ({
			order: text(row.order_id),
			entry: text(row.entry_id),
			item: text(row.item_id),
			ratio: decimal(row.quantity)
		})),
		lots: of('lot').map(lot),
		locks: of('lock').map((row) => ({
			...lot(row),
			order: text(row.order_id),
			entry: text(row.entry_id)
		}))
	});
	const switched_on = of('setting').some((row) => text(row.quantity) === '1');
	if (plan.put.length + plan.remove.length === 0)
		return { switched_on, unlocked: plan.unlocked.length, refused: 0 };
	const line = (lock: StockLock, remove: boolean) =>
		`<lock remove="${remove ? 1 : 0}" order="${lock.order}" entry="${lock.entry}" item="${lock.item}" warehouse="${lock.warehouse}" place="${lock.place}" lot="${escape(lock.lot)}" quantity="${formatQty(lock.quantity, 6)}"/>`;
	const [written] = yield* Schema.decodeUnknownEffect(
		Schema.Tuple([Schema.Struct({ refused: Text })])
	)(
		yield* query(ctx, {
			op: 'call',
			procedure: { schema: 'sys', name: 'sp_executesql' },
			transaction: 'serializable',
			max_rows: 1,
			arguments: {
				stmt: stockLocksWriteSql,
				params: '@document nvarchar(max),@write_account nvarchar(73)',
				document: document([
					...plan.remove.map((lock) => line(lock, true)),
					...plan.put.map((lock) => line(lock, false))
				]),
				write_account: target.account
			}
		})
	).pipe(
		Effect.mapError(
			(cause) => new SourceRowInvalid({ column: '$stock_locks', reason: String(cause) })
		)
	);
	return { switched_on, unlocked: plan.unlocked.length, refused: Number(text(written.refused)) };
});

/**
 * Makes Kingdee's locks equal to what this workspace has reserved, where the connection asks for it, so the Kingdee
 * program refuses a DO that would take reserved goods for another order. It runs with every read and write of the order
 * lines: a reservation is locked as it is sent, and each read puts right what moved in Kingdee or ended here. It owns
 * every sales-order lock of the ledger, so one workspace of each Kingdee database switches it on.
 *
 * It answers `null` where nothing is asked, else whether Kingdee checks its locks at all.
 */
export const keepStockLocks = Effect.fnUntraced(function* (
	ledger: InstanceId<'kingdee'>,
	ctx: DatabaseContext &
		Pick<WorkspaceQuery, 'query'> & {
			readonly configuration: unknown;
			readonly today: PlainDate;
		},
	/** The Kingdee rows of lines sent just now, which no read has brought back yet. */
	sent: ReadonlyMap<string, { readonly order: string; readonly entry: string }> = new Map()
) {
	const target = kingdeeLockTarget(ctx.configuration);
	if (!target) return null;
	const { order_lines, warehouses } = yield* ctx.query({
		order_lines: {
			where: {
				reserved: { gt: '0' },
				// a reservation counts while its day, its batch's or else its order's, is today or later
				or: [
					{ group: { is: { estimated_delivery_date: { gte: ctx.today } } } },
					{
						group: { is_null: true },
						order: { is: { estimated_delivery_date: { gte: ctx.today } } }
					}
				],
				order: { is: { ledger: { eq: ledger }, voided: { eq: false } } }
			},
			fields: ['reserved', 'source_entry_id'],
			order: { fields: ['warehouse', 'kingdee'] },
			limit: 10_000
		},
		warehouses: {
			where: { source: { eq: ledger } },
			fields: ['external_code', 'group_code'],
			limit: 10_000
		}
	});
	const regionOf = new Map<Id<'warehouses'>, string | null>(
		warehouses.rows.map((row) => [row.id, regionKeyOf(row)])
	);
	const wanted = order_lines.rows.flatMap(
		({ id, reserved, source_entry_id, order }): readonly Wanted[] => {
			const at =
				sent.get(id) ??
				(source_entry_id && order?.kingdee && !order.kingdee.closed
					? { order: order.kingdee.fid, entry: source_entry_id }
					: null);
			const region = order?.warehouse ? regionOf.get(order.warehouse) : undefined;
			return at && region
				? [
						{
							...at,
							quantity: reserved,
							warehouses: warehouses.rows
								.filter((row) => regionOf.get(row.id) === region)
								.map((row) => row.external_code)
						}
					]
				: [];
		}
	);
	const { switched_on } = yield* syncStockLocks(ctx, target, wanted);
	return { checked: switched_on || wanted.length === 0 };
});
