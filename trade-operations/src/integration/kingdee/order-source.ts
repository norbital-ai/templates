import { BigDecimal, Effect, Option, Schema } from 'effect';
import {
	sha256_hex,
	type Health,
	type Id,
	type ReadAnswer,
	type Row,
	type SyncCtx,
	type Json,
	type Where
} from '@norbital-ai/fuselage';
import { FacilityFailure } from '@norbital-ai/fuselage/errors';
import {
	IMPORTED,
	fallbackOrderUuid,
	importedOrderKey,
	queryIdForOrderUuid
} from './order-identity.js';
import { NO_CUSTOMER_PO } from './order-batch.js';
import { sourceOrderUuid } from './submission.js';
import { requireReadAccount } from './sql.js';
import { bills, type Bill, type Direction } from './bills.js';
import { kingdeeWriteTarget } from './configuration.js';
import {
	columns,
	currency,
	Instant,
	PlainDate,
	query,
	SourceRowInvalid,
	type DatabaseContext,
	type SourcePage,
	type SqlRow
} from './polling.js';

export type OrderSourceContext = Pick<SyncCtx<'kingdee'>, 'query' | 'configuration' | 'request'>;
type LocalLine = Pick<Row<'order_lines'>, 'id' | 'product_name'>;
const invalid = (name: string, reason: string): never => {
	throw new SourceRowInvalid({ column: name, reason });
};
export const exactId = (row: SqlRow, name: string): string => {
	const value = row[name];
	if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) return String(value);
	if (typeof value === 'string' && /^\d+$/.test(value.trim()))
		return BigInt(value.trim()).toString();
	return invalid(name, 'Expected an exact nonnegative Kingdee identifier');
};
export const flag = (row: SqlRow, name: string) =>
	typeof row[name] === 'boolean' ? row[name] : exactId(row, name) !== '0';
export const text = (row: SqlRow, name: string) => {
	const value = columns(row).text(name).trim();
	return value || invalid(name, 'Kingdee text is empty');
};
export const nullableText = (row: SqlRow, name: string) =>
	columns(row).text(name, null)?.trim() || null;
export const checked = <A>(read: () => A) =>
	Effect.try({
		try: read,
		catch: (cause) =>
			cause instanceof SourceRowInvalid
				? cause
				: new SourceRowInvalid({ column: '$row', reason: String(cause) })
	});
export const isoCurrency = (row: SqlRow) =>
	currency(text(row, 'currency') === 'RMB' ? 'CNY' : text(row, 'currency'));
export const sourceDate = (row: SqlRow, name: string) => {
	const value = nullableText(row, name);
	return value === null || value.slice(0, 10) <= '1901-01-01'
		? null
		: PlainDate(value.slice(0, 10));
};
/** KIS leaves both approval columns NULL on an ordinary unapproved SO. */
const sourceChecker = (row: SqlRow) =>
	row['checker'] === null && sourceDate(row, 'checked_on') === null ? '0' : exactId(row, 'checker');

type OrderKey = {
	readonly type: 'int' | 'uniqueidentifier' | 'nvarchar(50)';
	readonly value: string;
};
/** Only the template supplies SQL and parameter types. Every data value travels separately. */
export type NativeProjection = { readonly sql: string; readonly keys?: readonly OrderKey[] };
const textId = (column: string) => `CONVERT(varchar(30),${column})`;
const padded = (column: string) => `RIGHT(REPLICATE('0',20)+CONVERT(varchar(20),${column}),20)`;
const ids = "(SELECT n.value('.', 'nvarchar(100)') FROM @ids.nodes('/ids/id') AS key_list(n))";
const nativeSql = Effect.fnUntraced(function* (
	ctx: DatabaseContext,
	statement: string,
	values: {
		readonly ids?: string;
		readonly branch?: string;
		readonly after?: string;
		readonly account?: string;
		readonly from?: string;
		readonly to?: string;
	} = {},
	keys: readonly OrderKey[] = []
) {
	return yield* query(ctx, {
		op: 'call',
		procedure: { schema: 'sys', name: 'sp_executesql' },
		arguments: {
			stmt: values.account ? requireReadAccount + '\n' + statement : statement,
			params:
				'@ids xml,@branch nvarchar(10),@after nvarchar(512),@from varchar(18),@to varchar(18)' +
				(values.account ? ',@read_account nvarchar(73)' : '') +
				keys.map((key, i) => `,@k${i} ${key.type}`).join(''),
			from: values.from ?? '0x0000000000000000',
			to: values.to ?? '0x0000000000000000',
			ids: values.ids ?? '<ids/>',
			branch: values.branch ?? '',
			after: values.after ?? '',
			...(values.account ? { read_account: values.account } : {}),
			...Object.fromEntries(keys.map((key, i) => [`k${i}`, key.value]))
		}
	});
});
/** Native SQL statements return at most one bounded key page, including the re-read lookahead. */
export const readNativeRows = Effect.fnUntraced(function* (
	ctx: DatabaseContext,
	source: NativeProjection,
	values: {
		readonly ids?: string;
		readonly branch?: string;
		readonly account?: string;
		readonly from?: string;
		readonly to?: string;
	} = {}
) {
	const rows: SqlRow[] = [];
	let after = '';
	for (;;) {
		const page = yield* nativeSql(
			ctx,
			`SELECT TOP 1000 * FROM (${source.sql}) AS source WHERE __key COLLATE Latin1_General_BIN2 > @after COLLATE Latin1_General_BIN2 ORDER BY __key COLLATE Latin1_General_BIN2`,
			{ ...values, after },
			source.keys
		);
		if (page.length > 1000)
			return yield* new SourceRowInvalid({
				column: '$result',
				reason: 'Kingdee exceeded the native page bound'
			});
		yield* checked(() => {
			let previous = after;
			for (const row of page) {
				const key = text(row, '__key');
				if (!/^[\x21-\x7e]{1,512}$/.test(key) || key <= previous)
					invalid('__key', 'Kingdee keys are not strictly increasing and unique');
				previous = key;
			}
		});
		const accepted = page.slice(0, 999);
		rows.push(...accepted);
		if (page.length < 1000) return rows;
		after = text(accepted[998] ?? {}, '__key');
	}
});
const batches = <A>(values: readonly A[]) =>
	Array.from({ length: Math.ceil(values.length / 200) }, (_, i) =>
		values.slice(i * 200, (i + 1) * 200)
	);
export const selectByIds = Effect.fnUntraced(function* (
	ctx: DatabaseContext,
	projection: NativeProjection | ((batch: readonly string[]) => NativeProjection),
	values: readonly string[],
	branch = '',
	account?: string
) {
	const rows = new Map<string, SqlRow>();
	for (const batch of batches([...new Set(values)])) {
		const source = yield* checked(() =>
			typeof projection === 'function' ? projection(batch) : projection
		);
		const xml = source.keys
			? '<ids/>'
			: yield* checked(
					() =>
						`<ids>${batch
							.map((value) => {
								if (!/^(?:[0-9]+|[0-9a-f-]{36})$/i.test(value))
									return invalid('$id', 'Expected a Kingdee integer or owned UUID');
								return `<id>${value}</id>`;
							})
							.join('')}</ids>`
				);
		const page = yield* readNativeRows(ctx, source, {
			ids: xml,
			branch,
			...(account === undefined ? {} : { account })
		});
		yield* checked(() => {
			for (const row of page) {
				const key = text(row, '__key');
				const prior = rows.get(key);
				// One physical record can be found through several input batches.
				if (prior && JSON.stringify(prior) !== JSON.stringify(row))
					invalid('__key', 'Kingdee returned conflicting observations for the same key');
				rows.set(key, row);
			}
		});
	}
	return [...rows.values()];
});

const ceilingSql = `SELECT database_guid,recovery_fork_guid,
CONVERT(varchar(33),SYSUTCDATETIME(),126)+'Z' AS observed_at,
CONVERT(varchar(18),MIN_ACTIVE_ROWVERSION(),1) AS upper
FROM sys.database_recovery_status WHERE database_id=DB_ID()`;

const orderLineProjection = (bill: Bill): NativeProjection => ({
	sql: `
SELECT ${padded('line.FDetailID')} AS __key,${textId('line.FInterID')} AS fid,
 ${textId('line.FDetailID')} AS detail_id,${textId('line.FEntryID')} AS entry_id,
 ${textId('line.FItemID')} AS item_id,unit.FName AS unit,
 CONVERT(varchar(100),line.FQty) AS quantity,
 CONVERT(varchar(100),ISNULL(line.FStockQty,0)) AS stock_qty,
 ISNULL(line.FMrpClosed,0) AS mrp_closed,
 CONVERT(varchar(100),line.${bill.price.exclusive}) AS unit_price,
 CONVERT(varchar(100),line.${bill.price.inclusive}) AS unit_price_inclusive,
 CONVERT(varchar(100),line.${bill.price.rate}) AS tax_rate,CONVERT(varchar(100),line.FAmount) AS net_amount,
 CONVERT(varchar(100),line.${bill.price.tax}) AS tax_amount,CONVERT(varchar(100),line.FAllAmount) AS gross_amount,
 CONVERT(varchar(10),line.FDate,23) AS delivery_on,
 ${textId(`line.${bill.notes.packaging}`)} AS packaging${bill.notes.purchaseOrder === null ? '' : `,line.${bill.notes.purchaseOrder} AS purchase_order_no`}
FROM dbo.${bill.order}Entry line LEFT JOIN dbo.t_Item unit ON unit.FItemID=line.FUnitID AND unit.FItemClassID=7
WHERE line.FBrNO=@branch AND line.FInterID IN ${ids}`
});
/** Families are discovered from an owned UUID first; a bill number alone never establishes ownership. */
// an order without settlement terms names the method `*`, which is 0, or in 2019 -1
const familyColumns = (bill: Bill) => `${textId('head.FInterID')} AS fid,head.FBrNo AS branch,
 CONVERT(varchar(36),head.${bill.correlation}) AS uuid,head.FBillNo AS reference,cur.FNumber AS currency,
 head.FVersionNo AS version,head.FCancellation AS cancelled,head.FChangeMark AS archive,
 CASE WHEN head.FClosed<>0 OR head.FStatus=3 THEN 1 ELSE 0 END AS closed,
 ${textId('head.FCheckerID')} AS checker,CONVERT(varchar(10),head.FCheckDate,23) AS checked_on,
 ${textId('head.FEmpID')} AS employee_id,seller.FName AS employee_name,${textId('head.FDeptID')} AS department_id,${textId(`head.${bill.party}`)} AS party_id,party.FName AS party_name,
 CONVERT(varchar(10),head.FDate,23) AS ordered_on,settlement.FNumber AS settlement,
 CONVERT(varchar(100),CAST(head.FExchangeRate AS decimal(28,10))) AS exchange_rate,
 CASE WHEN EXISTS(SELECT 1 FROM dbo.${bill.order}Entry priced WHERE priced.FBrNO=head.FBrNo AND priced.FInterID=head.FInterID AND priced.${bill.price.inclusive}<>ROUND(priced.${bill.price.inclusive},4)) THEN 0 ELSE 1 END AS tax_inclusive,
 (SELECT CONVERT(varchar(10),MAX(due.FDate),23) FROM dbo.${bill.order}Entry due WHERE due.FBrNO=head.FBrNo AND due.FInterID=head.FInterID) AS delivery_on,
 ${bill.notes.customerOrder === null ? 'NULL' : `NULLIF(head.${bill.notes.customerOrder},'${NO_CUSTOMER_PO}')`} AS customer_po_no,
 CONVERT(varchar(18),CONVERT(binary(8),head.FOperDate),1) AS rowversion
FROM dbo.${bill.order} head
 LEFT JOIN dbo.t_Currency cur ON cur.FCurrencyID=head.FCurrencyID
 LEFT JOIN dbo.${bill.parties} party ON party.FItemID=head.${bill.party}
 LEFT JOIN dbo.t_Settle settlement ON settlement.FItemID=CASE WHEN head.FSettleID=-1 THEN 0 ELSE head.FSettleID END
 LEFT JOIN dbo.t_Emp seller ON seller.FItemID=head.FEmpID`;
/** Keep both indexed columns native. KIS stores SO UUIDs as GUIDs and PO correlations as text. */
export const familyProjection =
	(bill: Bill) =>
	(batch: readonly string[]): NativeProjection => {
		const native: string[] = [];
		const fallback: string[] = [];
		const keys = batch.map((value, i): OrderKey => {
			if (/^[1-9]\d{0,9}$/.test(value) && Number(value) <= 2147483647) {
				fallback.push(`@k${i}`);
				return { type: 'int', value };
			}
			if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value))
				return invalid('$id', 'Expected a Kingdee UUID or a positive SQL integer');
			native.push(`@k${i}`);
			return { type: bill.direction === 'sales' ? 'uniqueidentifier' : 'nvarchar(50)', value };
		});
		const filters = [];
		if (native.length) filters.push(`anchor.${bill.correlation} IN (${native.join(',')})`);
		if (fallback.length) filters.push(`anchor.FInterID IN (${fallback.join(',')})`);
		return {
			keys,
			sql: `/* kingdee-${bill.name}-orders */
SELECT ${padded('head.FInterID')} AS __key,${familyColumns(bill)}
WHERE head.FBrNo=@branch AND EXISTS (
 SELECT 1 FROM dbo.${bill.order} anchor WHERE anchor.FBrNo=head.FBrNo AND anchor.FBillNo=head.FBillNo
 AND (${filters.join(' OR ')}))`
		};
	};
/** One owned order's bill family: its live header, every archived version, and their lines. */
type SourceFamily = {
	readonly reference: string;
	readonly headers: readonly SqlRow[];
	readonly live: SqlRow;
	readonly lines: readonly SqlRow[];
};
/** An owned order Kingdee holds in a way no read can take. */
export type BrokenOrder = {
	readonly order: Id<'orders'>;
	readonly reference: string;
	readonly column: string;
	readonly reason: string;
};
/** The owned orders as Kingdee holds them, and those it holds in a way no read can take: one never stops the others. */
export const readSourceOrderFamilies = Effect.fnUntraced(function* (
	bill: Bill,
	owned: readonly { readonly order: Id<'orders'>; readonly uuid: string }[],
	ctx: DatabaseContext & { readonly configuration: { readonly branchNo: string } }
) {
	const none = { orders: [], broken: [] };
	const anchors = new Map<string, Id<'orders'>>();
	for (const owner of owned) {
		const uuid = owner.uuid.toLowerCase();
		const prior = anchors.get(uuid);
		if (prior && prior !== owner.order)
			return yield* new SourceRowInvalid({
				column: 'FUUID',
				reason: 'An owned source UUID belongs to multiple local orders'
			});
		anchors.set(uuid, owner.order);
	}
	const queryIds = [...anchors.keys()].flatMap((uuid) => {
		const id = queryIdForOrderUuid(uuid, bill.direction);
		return id === null ? [] : [id];
	});
	if (queryIds.length === 0) return none;
	const headers = yield* selectByIds(
		ctx,
		familyProjection(bill),
		queryIds,
		ctx.configuration.branchNo
	);
	if (headers.length === 0) return none;
	const headerFids = yield* checked(() => headers.map((row) => exactId(row, 'fid')));
	const lines = yield* selectByIds(
		ctx,
		orderLineProjection(bill),
		headerFids,
		ctx.configuration.branchNo
	);
	const verified = yield* selectByIds(
		ctx,
		familyProjection(bill),
		queryIds,
		ctx.configuration.branchNo
	);
	const stamp = (header: SqlRow) =>
		JSON.stringify(
			['fid', 'rowversion', 'version', 'archive', 'cancelled', 'checker', 'checked_on'].map(
				(name) => header[name] ?? null
			)
		);
	const after = new Set(verified.map(stamp));
	const coherent =
		headers.length === verified.length && headers.every((header) => after.has(stamp(header)));
	if (!coherent)
		return yield* new FacilityFailure({
			kind: 'upstream',
			message: `The Kingdee ${bill.label} family changed while its complete lines were being read; retry the observation`
		});
	return yield* checked(() => {
		// a header names its order by its UUID; an archived version without one, by the bill number it shares with it
		const named = headers.map((header) => {
			if (text(header, 'branch') !== ctx.configuration.branchNo)
				invalid('FBrNo', 'Kingdee returned a version from another branch');
			const uuid = nullableText(header, 'uuid')?.toLowerCase();
			return (
				(uuid ? anchors.get(uuid) : undefined) ??
				anchors.get(fallbackOrderUuid(bill.direction, exactId(header, 'fid')))
			);
		});
		const byReference = new Map<string, Set<Id<'orders'>>>();
		for (const [index, header] of headers.entries()) {
			const order = named[index];
			const reference = text(header, 'reference');
			if (order) byReference.set(reference, (byReference.get(reference) ?? new Set()).add(order));
		}
		const families = new Map<Id<'orders'>, SqlRow[]>();
		for (const [index, header] of headers.entries()) {
			const sharing = byReference.get(text(header, 'reference'));
			const order = named[index] ?? (sharing?.size === 1 ? [...sharing][0] : undefined);
			if (order) families.set(order, [...(families.get(order) ?? []), header]);
		}
		const orders: {
			readonly order: Id<'orders'>;
			readonly reference: string;
			readonly source: KingdeeOrder;
		}[] = [];
		const broken: BrokenOrder[] = [];
		for (const [order, family] of families) {
			const live = family.filter((header) => !flag(header, 'archive'));
			const reference = text(live[0] ?? family[0] ?? {}, 'reference');
			try {
				const current = live[0];
				if (live.length !== 1 || !current)
					return invalid(
						'FChangeMark',
						`An owned Kingdee family must identify exactly one live ${bill.label}`
					);
				const versions = new Set<string>();
				for (const header of family) {
					const version = text(header, 'version');
					if (!/^\d{3}$/.test(version) || versions.has(version))
						invalid('FVersionNo', `Kingdee ${bill.label} versions are missing or ambiguous`);
					versions.add(version);
				}
				const source = kingdeeOrder(
					{
						reference,
						headers: family,
						live: current,
						lines: lines.filter((line) =>
							family.some((header) => exactId(header, 'fid') === exactId(line, 'fid'))
						)
					},
					bill.direction
				);
				orders.push({ order, reference, source });
			} catch (cause) {
				if (!(cause instanceof SourceRowInvalid)) throw cause;
				broken.push({ order, reference, column: cause.column, reason: cause.reason });
			}
		}
		return { orders, broken };
	});
});
const sourceStatus = (header: SqlRow): 'draft' | 'issued' | 'void' =>
	flag(header, 'cancelled') && !flag(header, 'archive')
		? 'void'
		: sourceChecker(header) !== '0' && sourceDate(header, 'checked_on') !== null
			? 'issued'
			: 'draft';
/** A line's own name within its order: its entry number, and its item too where an earlier line has that number. */
const namedEntries = (lines: readonly SqlRow[]) => {
	const taken = new Set<string>();
	return lines.map((line) => {
		const number = exactId(line, 'entry_id');
		const entry = taken.has(number) ? `${number}:${exactId(line, 'item_id')}` : number;
		if (taken.has(entry)) invalid('FEntryID', 'Kingdee order entry identities are ambiguous');
		taken.add(entry);
		return { line, number, entry };
	});
};
/** What Kingdee holds for one owned order: its live header and lines. */
export const kingdeeOrder = (family: SourceFamily, direction: Direction = 'sales') => {
	const header = family.live;
	const fid = exactId(header, 'fid');
	return {
		fid,
		uuid: nullableText(header, 'uuid')?.toLowerCase() ?? fallbackOrderUuid(direction, fid),
		reference: family.reference,
		version: text(header, 'version'),
		status: sourceStatus(header),
		closed: header['closed'] != null && flag(header, 'closed'),
		exchange_rate: columns(header).decimalText('exchange_rate'),
		// Kingdee's clerks enter the price with its tax: without it only where that price is the one it computed
		tax_inclusive: flag(header, 'tax_inclusive'),
		currency: isoCurrency(header),
		party: exactId(header, 'party_id'),
		employee: header['employee_id'] == null ? null : exactId(header, 'employee_id'),
		employee_name: nullableText(header, 'employee_name'),
		department: header['department_id'] == null ? null : exactId(header, 'department_id'),
		payment_terms: text(header, 'settlement'),
		ordered_on: PlainDate(text(header, 'ordered_on')),
		customer_po_no: nullableText(header, 'customer_po_no'),
		/** The delivery date its lines share, if they share one. */
		delivery_on: header['delivery_on'] == null ? null : sourceDate(header, 'delivery_on'),
		lines: namedEntries(family.lines.filter((line) => exactId(line, 'fid') === fid))
			.map(({ line, number, entry }) => {
				const r = columns(line);
				return {
					entry,
					number,
					detail: exactId(line, 'detail_id'),
					item: exactId(line, 'item_id'),
					unit: text(line, 'unit'),
					quantity: r.decimalText('quantity'),
					shipped_quantity: r.decimalText('stock_qty', '0'),
					line_closed: line['mrp_closed'] != null && flag(line, 'mrp_closed'),
					exclusive: r.decimalText('unit_price'),
					inclusive: r.decimalText('unit_price_inclusive'),
					tax_rate: r.decimalText('tax_rate'),
					net: r.decimalText('net_amount'),
					tax: r.decimalText('tax_amount'),
					total: r.decimalText('gross_amount'),
					delivery_on: sourceDate(line, 'delivery_on'),
					// KIS writes 0 where the line names none
					packaging:
						line['packaging'] == null || !flag(line, 'packaging')
							? null
							: exactId(line, 'packaging'),
					purchase_order_no: nullableText(line, 'purchase_order_no')
				};
			})
			.sort((a, b) => Number(a.entry) - Number(b.entry))
	};
};
export type KingdeeOrder = ReturnType<typeof kingdeeOrder>;
/**
 * Pairs each Kingdee entry with its order line: by the line's `source_entry_id`, else (a line the writer sent but no read
 * has bound yet) by what it is. A line takes the first free entry of its product and quantity, and then, since its
 * quantity may have changed here since, the first free one of its product; lines go in id order, as the writer allocated
 * their entries. The place in the list alone never pairs: a line added or deleted since would shift every other one.
 */
export function pairLines<
	L extends {
		readonly id: string;
		readonly source_entry_id: string | null;
		readonly product_code: string;
		readonly quantity: string;
	}
>(
	local: readonly L[],
	kingdee: readonly Pick<KingdeeOrder['lines'][number], 'entry' | 'item' | 'quantity'>[]
) {
	const pairs = new Map<string, L>();
	for (const line of local)
		if (line.source_entry_id && kingdee.some((entry) => entry.entry === line.source_entry_id))
			pairs.set(line.source_entry_id, line);
	type Entry = (typeof kingdee)[number];
	const sameQuantity = (line: L, entry: Entry) =>
		BigDecimal.equals(
			BigDecimal.fromStringUnsafe(line.quantity),
			BigDecimal.fromStringUnsafe(entry.quantity)
		);
	const unbound = local
		.filter((line) => !line.source_entry_id)
		.sort((a, b) => a.id.localeCompare(b.id));
	for (const alike of [sameQuantity, () => true])
		for (const line of unbound) {
			if ([...pairs.values()].includes(line)) continue;
			const entry = kingdee.find(
				(candidate) =>
					!pairs.has(candidate.entry) &&
					candidate.item === line.product_code &&
					alike(line, candidate)
			);
			if (entry) pairs.set(entry.entry, line);
		}
	return pairs;
}
/** `values` in lists of at most 1,000: one read's page of them. Every local read by a list of keys takes them this way. */
export const inChunks = <A>(values: readonly A[]) =>
	Array.from({ length: Math.ceil(values.length / 1000) }, (_, i) =>
		values.slice(i * 1000, (i + 1) * 1000)
	);
const ownedFields = [
	'direction',
	'write_target',
	'source_order_key',
	'owner',
	'kingdee',
	'currency',
	'tax_inclusive',
	'trade',
	'estimated_delivery_date',
	'updated_at',
	'line_count',
	'revision'
] as const;
/** A confirmed order written to Kingdee, with its anchor: the UUID its Kingdee order carries (`sourceOrderUuid`). */
export type OwnedOrder = Omit<
	Pick<Row<'orders'>, 'id' | (typeof ownedFields)[number]>,
	'write_target' | 'source_order_key'
> & {
	readonly write_target: NonNullable<Row<'orders'>['write_target']>;
	readonly source_order_key: string;
	readonly party: Pick<Row<'parties'>, 'external_code'> | null;
	readonly uuid: string;
	/** An edit here that Kingdee has not taken yet. */
	readonly unsent: boolean;
	/** Kingdee refused the last edit here for good: its own terms return. */
	readonly refused: boolean;
	/** An approval holds the order: no sync may write it until it is decided. */
	readonly held: boolean;
};
/**
 * The ledger's owned orders (confirmed, written to Kingdee, of `directions`) that `where` names, a keyset batch at a time
 * so no ledger is too large; with `uuids`, only those anchored on one of them. With `page`, only the first `size` whose
 * key comes after `after`: a sweep holds one page of a ledger, never all of it.
 */
export const readOwned = Effect.fnUntraced(function* (
	ctx: Pick<OrderSourceContext, 'query'>,
	instance: Id<'sys_integration'>,
	directions: readonly Direction[],
	where: Where<'orders'>,
	uuids?: ReadonlySet<string>,
	page?: { readonly after: string | null; readonly size: number }
) {
	const request = {
		orders: {
			where: {
				...where,
				ledger: { eq: instance },
				direction: { in: [...directions] },
				linked: { eq: true },
				write_target: { is_null: false },
				source_order_key: page?.after ? { gt: page.after } : { is_null: false }
			},
			fields: ownedFields,
			party: { fields: ['external_code'] },
			order_by: { source_order_key: 'asc' },
			limit: page?.size ?? 1000
		}
	} as const;
	const owned: OwnedOrder[] = [];
	const keep = function* (batch: ReadAnswer<typeof request>['orders']['rows']) {
		for (const order of batch) {
			if (!order.write_target || !order.source_order_key) continue;
			const uuid = yield* sourceOrderUuid(order.id, order.source_order_key);
			if (!uuids || uuids.has(uuid))
				owned.push({
					...order,
					write_target: order.write_target,
					source_order_key: order.source_order_key,
					uuid,
					unsent: order.$sync?.kingdee?.status === 'pending',
					refused: order.$sync?.kingdee?.status === 'failed',
					held: order.$approval !== undefined
				});
		}
	};
	// one page is one query: read in batches, the whole ledger would go by
	if (page) yield* keep((yield* ctx.query(request)).orders.rows);
	else yield* ctx.query(request, keep);
	return owned;
});
/**
 * The owned orders anchored on `uuids` beyond those `found` holds: an imported order by the key its UUID makes, any
 * other (whose anchor is a digest of the order) by one sweep of the ledger's owned orders, run only while a UUID
 * remains unresolved.
 */
export const ownedByUuid = Effect.fnUntraced(function* (
	ctx: Pick<OrderSourceContext, 'query' | 'configuration'>,
	instance: Id<'sys_integration'>,
	directions: readonly Direction[],
	uuids: readonly string[],
	found: readonly OwnedOrder[]
) {
	const known = new Set(found.map((order) => order.uuid));
	const target = kingdeeWriteTarget(ctx.configuration);
	const wanted = [...new Set(uuids)].filter((uuid) => !known.has(uuid));
	const imported =
		target && wanted.length > 0
			? yield* readOwned(ctx, instance, directions, {
					or: inChunks(wanted).map((chunk) => ({
						source_order_key: {
							in: chunk.map((uuid) => importedOrderKey(target.account, target.branch, uuid))
						}
					}))
				})
			: [];
	for (const order of imported) known.add(order.uuid);
	const unresolved = new Set(wanted.filter((uuid) => !known.has(uuid)));
	return [
		...imported,
		// an order written here: one Kingdee made names itself in its key, and was looked up by it
		...(unresolved.size > 0
			? yield* readOwned(
					ctx,
					instance,
					directions,
					{ not: { source_order_key: { like: `${IMPORTED}%` } } },
					unresolved
				)
			: [])
	];
});
/** `orders` once each, by id. */
export const distinctOrders = <O extends { readonly id: Id<'orders'> }>(orders: readonly O[]) => [
	...new Map(orders.map((order) => [order.id, order])).values()
];
/** Each owned order's live Kingdee order, its entries paired with the order's lines; `broken` as the families answer it. */
// A history page can fan out to deliveries, invoices and individual cash allocations.
// Read only the keys before fetching an order's payload. A lookahead keeps the cursor on
// the last processed order even if a concurrent cancellation removes one of those keys.
const HISTORY_BATCH = 20;
const byKey = (
	a: { readonly source_order_key: string },
	b: { readonly source_order_key: string }
) =>
	a.source_order_key < b.source_order_key ? -1 : a.source_order_key > b.source_order_key ? 1 : 0;
/** The next orders of a sweep, by key, after the one its last page ended on; `next` is where the page after begins. */
export const nextOwned = <O extends { readonly source_order_key: string }>(
	orders: readonly O[],
	after: string | null,
	size: number
) => {
	const left = orders
		.filter((order) => after === null || order.source_order_key > after)
		.sort(byKey);
	const batch = left.slice(0, size);
	return { batch, next: left.length > size ? batch.at(-1)?.source_order_key : undefined };
};
export type CursorAttention = { readonly code: string; readonly message: string };
const CursorAttention = Schema.Struct({
	code: Schema.String,
	message: Schema.String
});
const cursorKey = Schema.String.check(Schema.isPattern(/^(?:[\x21-\x7e]{1,512})?$/));
const cursorBase = {
	protocol: Schema.Literal('kingdee-owned-v1'),
	source: Schema.String,
	bookmark: Schema.String,
	token: Schema.String,
	waiting: Schema.optionalKey(Schema.Array(Schema.String)),
	drafts: Schema.optionalKey(Schema.Array(Schema.String)),
	staged: Schema.optionalKey(Schema.Array(Schema.String)),
	attention: Schema.optionalKey(CursorAttention),
	/** What the read covered: more of Kingdee to read begins it again. */
	extent: Schema.optionalKey(Schema.String)
};
const Cursor = Schema.Union([
	Schema.Struct({
		...cursorBase,
		phase: Schema.Literal('finished')
	}),
	Schema.Struct({
		...cursorBase,
		phase: Schema.Literal('window'),
		after: cursorKey,
		upper: Schema.String
	}),
	Schema.Struct({
		...cursorBase,
		phase: Schema.Literal('owned_sweep'),
		after: cursorKey,
		upper: Schema.String,
		ownedAfter: cursorKey
	})
]);
const verifyOwnedCursor = Effect.fnUntraced(function* (cursor: Json | null, source: string) {
	const previous =
		cursor === null
			? null
			: yield* Schema.decodeUnknownEffect(Cursor)(cursor).pipe(
					Effect.mapError(
						(cause) => new SourceRowInvalid({ column: '$cursor', reason: String(cause) })
					)
				);
	const old = previous?.source.split(':');
	const current = source.split(':');
	if (old && (old[0] !== current[0] || old[1] !== current[1]))
		return yield* new SourceRowInvalid({
			column: '$cursor',
			reason:
				'The source database, recovery fork or branch changed; review the source before resetting its cursor'
		});
	return previous;
});
const WAITING = 500;
const within = (column: string) =>
	`${column}>=CONVERT(binary(8),@from,1) AND ${column}<CONVERT(binary(8),@to,1)`;
const liveHeaderFilter = (bill: Bill) =>
	[
		'head.FBrNo=@branch',
		within('head.FOperDate'),
		// an amendment archives the version it replaces
		'head.FChangeMark=0'
	].join(' AND ');
const missingDraftOrdersArm = `UNION ALL
SELECT n.value('@d','varchar(20)') AS direction,
 LEFT(n.value('@d','varchar(20)'),1)+RIGHT(REPLICATE('0',20)+CONVERT(varchar(20),n.value('@f','int')),20) AS __key,
 CONVERT(varchar(30),n.value('@f','int')) AS fid,@branch AS branch,NULL AS uuid,NULL AS reference,NULL AS currency,
 '000' AS version,1 AS cancelled,0 AS archive,0 AS closed,'0' AS checker,NULL AS checked_on,NULL AS employee_id,NULL AS employee_name,NULL AS department_id,
 NULL AS party_id,NULL AS party_name,NULL AS ordered_on,NULL AS settlement,NULL AS exchange_rate,NULL AS tax_inclusive,NULL AS delivery_on,NULL AS customer_po_no,NULL AS rowversion
FROM @ids.nodes('/ids/r') AS watched(n)
WHERE (n.value('@d','varchar(20)')='sales' AND NOT EXISTS (SELECT 1 FROM dbo.SEOrder h WHERE h.FBrNo=@branch AND h.FInterID=n.value('@f','int') AND h.FChangeMark=0))
 OR (n.value('@d','varchar(20)')='purchasing' AND NOT EXISTS (SELECT 1 FROM dbo.POOrder h WHERE h.FBrNo=@branch AND h.FInterID=n.value('@f','int') AND h.FChangeMark=0))`;
/** The order headers of the branch that moved in the window, each keyed and named by its direction. */
export const headerWindow = (directions: readonly Direction[], first = false) =>
	`${directions
		.map(
			(direction) =>
				`SELECT '${direction}' AS direction,'${direction[0]}'+${padded('head.FInterID')} AS __key,${familyColumns(bills[direction])}
WHERE ${liveHeaderFilter(bills[direction])}`
		)
		.join('\nUNION ALL\n')}${first ? '' : `\n${missingDraftOrdersArm}`} /* kingdee-order-window */`;
/** Lightweight header window for line syncs: carries only the owned UUID and FInterID without master joins. */
export const headerUuidWindow = (directions: readonly Direction[]) =>
	`${directions
		.map((direction) => {
			const bill = bills[direction];
			return `SELECT '${direction}' AS direction,'${direction[0]}'+${padded('head.FInterID')} AS __key,${textId('head.FInterID')} AS fid,CONVERT(varchar(36),head.${bill.correlation}) AS uuid,head.FChangeMark AS archive
FROM dbo.${bill.order} head
WHERE ${liveHeaderFilter(bill)}`;
		})
		.join('\nUNION ALL\n')} /* kingdee-order-window */`;
/**
 * The orders a goods movement, return, invoice or settlement that moved in the window belongs to. KIS stamps document
 * headers, never their lines, so each is followed from its header to the order its lines name; a settlement allocated
 * to an invoice moves that invoice's open item in `t_RP_Contact`.
 */
const invalidCursor = (reason: string) => new SourceRowInvalid({ column: '$cursor', reason });
/**
 * The order headers of the branch whose native rowversion moved since the bookmark, a page at a time: `[bookmark, upper)`
 * with `upper` the server's oldest active rowversion, captured before any row. Nothing is listed in full: when `upper`
 * equals `bookmark` and no draft DOs are watched, the window query itself is skipped (one probe only). An SO whose read
 * waits on something local (a customer not synchronized yet) is kept by UUID and read again only when the token, the
 * caller's summary of what it could be waiting on, changes; any `attention` health is stored on the cursor so a quiet
 * tick answers without querying or waking the workspace database even while orders wait.
 */
export const orderWindow = Effect.fnUntraced(function* (
	ctx: DatabaseContext & { readonly configuration: { readonly branchNo: string } },
	cursor: Json | null,
	size: number,
	moved: string | ((initial: boolean) => string),
	options?: {
		readonly skipInitialScan?: boolean;
		readonly extent?: string;
		readonly localTokenPrefix?: string;
	}
) {
	const [current] = yield* nativeSql(ctx, ceilingSql);
	const observed = yield* checked(() => {
		const upper = text(current ?? {}, 'upper').toLowerCase();
		if (!/^0x[0-9a-f]{16}$/.test(upper)) invalid('upper', 'The rowversion ceiling is unavailable');
		return {
			database: text(current ?? {}, 'database_guid'),
			fork: text(current ?? {}, 'recovery_fork_guid'),
			at: Instant(text(current ?? {}, 'observed_at')),
			upper
		};
	});
	const scope = `${sha256_hex(JSON.stringify({ database: observed.database, fork: observed.fork }))}:${sha256_hex(ctx.configuration.branchNo)}`;
	const saved = yield* verifyOwnedCursor(cursor, scope);
	// A date-basis change may restart the scan only after checking the saved source
	// and its bookmark. Never discard a foreign or malformed cursor as a first sync.
	if (saved && observed.upper < saved.bookmark)
		return yield* invalidCursor('The source rowversion moved behind the saved bookmark');
	const matchesBasis =
		!options?.localTokenPrefix || saved?.token.split('|')[1]?.startsWith(options.localTokenPrefix);
	const previous = saved?.extent === options?.extent && matchesBasis ? saved : null;
	const open = previous && previous.phase !== 'finished' ? previous : null;
	const from = previous?.bookmark ?? '0x0000000000000000';
	const initial = from === '0x0000000000000000';
	const to = open?.upper ?? observed.upper;
	const after = open?.after ?? '';
	if (to < from)
		return yield* invalidCursor('The source rowversion moved behind the saved bookmark');
	const watchedDrafts = previous?.drafts ?? [];
	const pendingStaged = previous?.staged ?? [];
	const ownedAfter = previous?.phase === 'owned_sweep' ? previous.ownedAfter : null;
	const emptyWindow =
		!initial &&
		previous !== null &&
		after === '' &&
		to === from &&
		ownedAfter === null &&
		watchedDrafts.length === 0;
	const skipScan = (initial && options?.skipInitialScan === true) || emptyWindow;
	const page = skipScan
		? []
		: yield* Effect.gen(function* () {
				const movedSql = typeof moved === 'function' ? moved(initial) : moved;
				const draftsXml = watchedDrafts.length
					? yield* checked(
							() =>
								`<ids>${watchedDrafts
									.map((entry) => {
										const [direction, orderFid, deliveryFid] = entry.split(':');
										if (
											(direction !== 'sales' && direction !== 'purchasing') ||
											!/^\d+$/.test(orderFid ?? '') ||
											!/^\d+$/.test(deliveryFid ?? '')
										)
											return invalid('$cursor', 'Malformed watched draft delivery entry');
										return `<r d="${direction}" o="${orderFid}" f="${deliveryFid}"/>`;
									})
									.join('')}</ids>`
						)
					: '<ids/>';
				return yield* nativeSql(
					ctx,
					`SELECT TOP ${size + 1} * FROM (${movedSql}) AS source WHERE __key COLLATE Latin1_General_BIN2 > @after COLLATE Latin1_General_BIN2 ORDER BY __key COLLATE Latin1_General_BIN2`,
					{ ids: draftsXml, branch: ctx.configuration.branchNo, after, from, to }
				);
			});
	const headers = page.slice(0, size);
	const more = page.length > size;
	const first = after === '';
	const kept = previous?.waiting ?? [];
	// the orders this page's headers name; a document's header names none, so a page of those may have read any it holds
	const read = headers.flatMap((header) =>
		typeof header['uuid'] === 'string' ? [header['uuid'].toLowerCase()] : []
	);
	const orderPage = headers.length === 0 || read.length > 0;
	return {
		account: `${observed.database}/${observed.fork}`.toLowerCase(),
		observedAt: observed.at,
		/** True while scanning the initial `[0x0, upper)` window before any bookmark is stored. */
		initial,
		/** The token the last completed read left, `null` before any. */
		before: previous?.token ?? null,
		headers,
		first,
		more,
		/** The Kingdee drafts this feed watches for, as the last read left them. */
		drafts: watchedDrafts,
		/** Orders wait to be read again. */
		waits: kept.length > 0,
		/** The last owned order id paged when an owned-order sweep spans invocations, else `null`. */
		ownedAfter,
		/**
		 * Nothing moved since the bookmark and no sweep is open: with nothing changed here either, any waiting orders
		 * cannot have changed their local retry token, so the read answers its cursor and stored health without querying
		 * the workspace.
		 */
		quiet:
			previous !== null &&
			first &&
			headers.length === 0 &&
			!more &&
			ownedAfter === null &&
			pendingStaged.length === 0,
		/**
		 * The waiting orders `token` sends again, and the cursor this page leaves, marked `left`, with the orders still
		 * waiting.
		 */
		with: (token: string, left = token) => {
			const retry = first && previous?.token !== token ? kept : [];
			return {
				retry,
				close: Effect.fnUntraced(function* (
					waiting: readonly string[],
					drafts?: readonly string[],
					ownedPage?: { readonly after: string; readonly holdToken?: string },
					attention?: CursorAttention,
					staged?: readonly string[],
					/** The retried orders this page of a sweep did not get to: they wait on. */
					unread: readonly string[] = []
				) {
					const held = kept.filter(
						(uuid) => (!retry.includes(uuid) || unread.includes(uuid)) && !read.includes(uuid)
					);
					const next = [...new Set([...held, ...waiting])];
					const nextStaged = staged ? [...new Set(staged)].slice(0, WAITING) : [];
					// the orders this page did not read keep what was said of them
					const heldAttention = held.length > 0 && orderPage ? previous?.attention : undefined;
					const resolved = attention
						? {
								...attention,
								message: [
									attention.message,
									...(held.length > 0 ? [`${held.length} more still wait.`] : []),
									...(next.length > WAITING
										? ['More Kingdee orders are waiting than this ledger retries.']
										: [])
								].join(' ')
							}
						: heldAttention;
					const health: Health | undefined = resolved
						? { state: 'attention', code: resolved.code, message: resolved.message }
						: undefined;
					const base = {
						protocol: 'kingdee-owned-v1' as const,
						source: scope,
						...(next.length ? { waiting: next.slice(0, WAITING) } : {}),
						...(drafts?.length ? { drafts: drafts.slice(0, WAITING) } : {}),
						...(nextStaged.length ? { staged: nextStaged } : {}),
						...(resolved ? { attention: resolved } : {}),
						...(options?.extent === undefined ? {} : { extent: options.extent }),
						token: ownedPage?.holdToken ?? left
					};
					if (ownedPage !== undefined) {
						return {
							more: true,
							...(health ? { health } : {}),
							cursor: {
								...base,
								phase: 'owned_sweep' as const,
								after,
								bookmark: from,
								upper: to,
								ownedAfter: ownedPage.after
							}
						};
					}
					const last = headers.at(-1);
					const continueForStaged = !more && nextStaged.length > 0;
					return {
						more: more || continueForStaged,
						...(health ? { health } : {}),
						cursor: more
							? {
									...base,
									phase: 'window' as const,
									after: yield* checked(() => text(last ?? {}, '__key')),
									bookmark: from,
									upper: to
								}
							: {
									...base,
									phase: 'finished' as const,
									// an empty incremental window keeps its bookmark so nothing is committed;
									// an initial read (from === 0x0) always advances to `to` so history is not re-scanned
									bookmark:
										!initial && previous !== null && first && headers.length === 0 ? from : to
								}
					};
				})
			};
		}
	};
});
/** Quiet no-op page that preserves any attention health recorded on a `kingdee-owned-v1` cursor. */
export const quietOwnedPage = (cursor: Json | null): SourcePage<never> => {
	const parsed = cursor === null ? Option.none() : Schema.decodeUnknownOption(Cursor)(cursor);
	const attention = Option.isSome(parsed) ? parsed.value.attention : undefined;
	return {
		rows: [],
		cursor,
		more: false,
		...(attention
			? {
					health: { state: 'attention' as const, code: attention.code, message: attention.message }
				}
			: {})
	};
};
