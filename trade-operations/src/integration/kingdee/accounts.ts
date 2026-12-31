// The accounts of customers and suppliers as Kingdee keeps them (`t_RP_Contact`): every audited invoice, credit note,
// receipt and payment with something left on it, or settled since the history starts, so any day after can be told as at.
import { Effect, Schema } from 'effect';
import {
	Decimal,
	sha256_hex,
	type InstanceId,
	type Json,
	type StoredRow,
	type SyncCtx
} from '@norbital-ai/fuselage';
import { earliestCutoff, historyFromSql } from '../../service/period/+service.js';
import { stepRange } from '../../service/period/+service.js';
import { currencyDigits } from '../../service/quantities/+service.js';
import { bills, type Direction } from './bills.js';
import {
	kingdeePayablesAccount,
	kingdeeReceivablesAccount,
	kingdeeSettlementRules,
	oneLedgerPerAccount,
	type SettlementRules
} from './configuration.js';
import {
	deleted,
	monthsIn,
	orderFloors,
	ordersHere,
	partiesHere,
	readMonths,
	settlementsHere,
	type OrderFloors
} from './monthly.js';
import { notedLines } from './noted-invoices.js';
import { settlementDate, termDueOn } from './order-batch.js';
import {
	checked,
	exactId,
	nullableText,
	readNativeRows,
	sourceDate,
	text
} from './order-source.js';
import { paymentPlans, validDate } from './payment-plans.js';
import {
	columns,
	currency,
	PlainDate,
	SourceRowInvalid,
	SourceUnavailable,
	type DatabaseContext,
	type SqlRow
} from './polling.js';

/** What Kingdee calls each entry: its `FType`. An expense is a supplier's alone. */
const kinds = {
	sales: { '3': 'invoice', '5': 'receipt' },
	purchasing: { '4': 'invoice', '2': 'expense', '6': 'payment' }
} as const;
const entriesOf = (direction: Direction, left: readonly string[]) => {
	const bill = bills[direction];
	const { rp, type, source } = bill.settlement;
	const sales = direction === 'sales';
	const settled = `k.FRP=${rp} AND k.FCheckDate>=CONVERT(datetime,'${historyFromSql}',112)`;
	/** The one entry an invoice has with a party; one paid in instalments has several, and none of them stands for it. */
	const only = `(SELECT FInvoiceID,FCustomer,MIN(FID) AS FID FROM dbo.t_RP_Contact WHERE FRP=${rp} AND FType=${type} AND FInvoiceID>0 GROUP BY FInvoiceID,FCustomer HAVING COUNT(*)=1)`;
	const types = Object.keys(kinds[direction]).join(',');
	return {
		settled,
		only,
		// the posted plan says when an invoice is due; a sale without one is due as its entry says
		due: `CASE WHEN i.FInterID IS NOT NULL THEN COALESCE(plans.open_due,plans.last_due${sales ? `,${validDate('c.FRPDate')}` : ''})
  WHEN c.FType<>${source} THEN ${validDate('c.FRPDate')} END`,
		from: `dbo.t_RP_Contact c
 LEFT JOIN dbo.${bill.invoice} i ON c.FType=${type} AND c.FInvoiceID>0 AND i.FInterID=c.FInvoiceID
 LEFT JOIN ${paymentPlans(rp)} plans ON plans.FInterID=i.FInterID
 LEFT JOIN (SELECT k.FContactID,COUNT_BIG(*) AS n,SUM(CAST(DATEDIFF(day,'20000101',k.FCheckDate) AS bigint)) AS days,SUM(k.FCheckAmount) AS amount
  FROM dbo.t_RP_NewCheckInfo k WHERE ${settled} GROUP BY k.FContactID) done ON done.FContactID=c.FID`,
		where: `c.FRP=${rp} AND c.FType IN (${types}) AND COALESCE(i.FCancellation,0)=0 AND (c.FRemainAmount<>0 OR done.n>0)${
			left.length > 0 ? ` AND c.FID NOT IN (${left.join(',')})` : ''
		}`,
		// what no kind above covers, or no day can be given: it would be missing from the account
		strange: `(SELECT COUNT_BIG(*) FROM dbo.t_RP_Contact c WHERE c.FRP=${rp} AND c.FRemainAmount<>0 AND COALESCE(c.FType,0) NOT IN (${types})${
			left.length > 0 ? ` AND c.FID NOT IN (${left.join(',')})` : ''
		})+(SELECT COUNT_BIG(*) FROM dbo.t_RP_NewCheckInfo WHERE FRP=${rp} AND FCheckDate IS NULL)`
	};
};
type Side = { readonly direction: Direction; readonly left: readonly string[] };
/** The ledger's month-end balance of goods received and not yet invoiced, what is owed as a plus. */
const accruals = `FROM dbo.t_Balance b JOIN dbo.t_Account a ON a.FAccountID=b.FAccountID AND a.FNumber='2202.03'
 WHERE b.FCurrencyID=0 AND b.FDetailID=0 AND b.FPeriod BETWEEN 1 AND 12 AND b.FYear*100+b.FPeriod>=${earliestCutoff.slice(0, 7).replace('-', '')}`;
const accrualMonth = `CONVERT(varchar(4),b.FYear)+'-'+RIGHT('0'+CONVERT(varchar(2),b.FPeriod),2)`;

/** What each month's entries add up to: one settled, changed, re-scheduled, added or taken off moves its month. */
const checkpoint = (sides: readonly Side[]) => {
	const books = sides.map(({ direction, left }) => {
		const of = entriesOf(direction, left);
		return `SELECT '${direction}' AS book,CONVERT(varchar(7),c.FFincDate,23) AS [month],COUNT_BIG(*) AS n,SUM(CAST(c.FID AS bigint)) AS ids,
   SUM(c.FRemainAmount) AS q,SUM(CAST(c.FID AS bigint)*DATEDIFF(day,'20000101',${of.due})) AS due,MAX(c.FModifyTime) AS rv,MAX(i.FOperDate) AS iv,
   SUM(CASE WHEN c.FStatus>0 THEN 1 ELSE 0 END) AS audited_n,
   SUM(done.n) AS sn,SUM(CAST(c.FID AS bigint)*done.days) AS sd,SUM(done.amount) AS sa
  FROM ${of.from} WHERE ${of.where} GROUP BY CONVERT(varchar(7),c.FFincDate,23)`;
	});
	const none = 'CAST(NULL AS bigint)';
	if (sides.some(({ direction }) => direction === 'purchasing'))
		books.push(`SELECT 'accrual',${accrualMonth},1,${none},-SUM(b.FEndBalance),${none},CAST(NULL AS binary(8)),CAST(NULL AS binary(8)),${none},${none},${none},${none}
  ${accruals} GROUP BY b.FYear,b.FPeriod`);
	return {
		sql: `/* kingdee-accounts-checkpoint */
SELECT 'accounts' AS __key,${sides.map(({ direction, left }) => entriesOf(direction, left).strange).join('+')} AS strange,
 COALESCE((SELECT * FROM (${books.join('\n UNION ALL ')}) months FOR JSON PATH),'[]') AS months`
	};
};
const accrualsRead = (months: readonly string[]) => ({
	sql: `/* kingdee-accruals */
SELECT ${accrualMonth} AS __key,${accrualMonth} AS [month],CONVERT(varchar(100),-SUM(b.FEndBalance)) AS amount
${accruals} AND ${accrualMonth} IN (${monthsIn(months)}) GROUP BY b.FYear,b.FPeriod`
});
const entriesRead = ({ direction, left }: Side, months: readonly string[]) => {
	const of = entriesOf(direction, left);
	const bill = bills[direction];
	const { type } = bill.settlement;
	const sales = direction === 'sales';
	const red = bill.invoiceTypes.join(',');
	const id = (column: string) => `CONVERT(varchar(30),${column})`;
	const amount = (value: string) => `CONVERT(varchar(100),${value})`;
	const day = (column: string) => `CONVERT(varchar(10),${column},23)`;
	return {
		sql: `/* kingdee-accounts-entries */
SELECT RIGHT(REPLICATE('0',20)+${id('c.FID')},20) AS __key,${id('c.FID')} AS entry,${id('c.FType')} AS type,${id('c.FCustomer')} AS party,
 COALESCE(i.FBillNo,c.FNumber) AS reference,${day('c.FFincDate')} AS dated_on,${day(of.due)} AS due_on,
 staff.FName AS staff_name,method.FName AS settlement,method.FNumber AS settlement_code,${day('made.delivered_on')} AS delivered_on,${id('made.order_fid')} AS [order],
 ${amount('c.FRemainAmount')} AS remaining,CASE WHEN c.FAmount<0 THEN ${id('origin.FID')} END AS reverses,
 CONVERT(bit,CASE WHEN c.FAmount>0 AND made.sourced=0 THEN 1 ELSE 0 END) AS standalone,
 CONVERT(bit,CASE WHEN c.FStatus>0 THEN 1 ELSE 0 END) AS audited,
 (SELECT ${day('k.FCheckDate')} AS [on],${amount('SUM(k.FCheckAmount)')} AS amount FROM dbo.t_RP_NewCheckInfo k
  WHERE k.FContactID=c.FID AND ${of.settled} GROUP BY ${day('k.FCheckDate')} HAVING SUM(k.FCheckAmount)<>0 ORDER BY [on] FOR JSON PATH) AS settlements,
 CASE WHEN c.FAmount<0 AND i.FInterID IS NOT NULL THEN (SELECT ${day('k.FCheckDate')} AS [on],${id('other.FID')} AS against,${amount('SUM(-ce.FCheckAmount)')} AS amount
  FROM dbo.t_RP_NewCheckInfo k JOIN dbo.t_rp_CheckEntry ce ON ce.FInterID=k.FInterID AND ce.FBillID=c.FInvoiceID AND ce.FType=${type} AND ce.FType_SRC=${type}
  JOIN ${of.only} other ON other.FInvoiceID=ce.FBillID_SRC AND other.FCustomer=c.FCustomer AND other.FID<>c.FID
  WHERE k.FContactID=c.FID AND ${of.settled} GROUP BY ${day('k.FCheckDate')},other.FID HAVING SUM(-ce.FCheckAmount)>0 ORDER BY [on],other.FID FOR JSON PATH) END AS [offsets]
FROM ${of.from}
-- the order Kingdee stamps on the invoice's lines, or a hand-entered line's note names, where it is one; and the first
-- delivery they bill, a credit note's through the invoice it corrects
LEFT JOIN (SELECT e.FInterID,MIN(${sales ? 'COALESCE(moved.FDate,noted.delivered_on)' : 'moved.FDate'}) AS delivered_on,
  MAX(CASE WHEN ISNULL(e.FSourceTranType,0)<>0 THEN 1 ELSE 0 END) AS sourced,MIN(NULLIF(o.FSettleID,0)) AS settle_id,
  CASE WHEN COUNT(DISTINCT o.FInterID)=1 THEN MIN(o.FInterID) END AS order_fid
  FROM dbo.${bill.invoice}Entry e
  LEFT JOIN dbo.${bill.invoice}Entry corrected ON e.FSourceTranType IN (${red}) AND corrected.FInterID=e.FSourceInterID AND corrected.FEntryID=e.FSourceEntryID
  LEFT JOIN dbo.ICStockBill moved ON moved.FTranType=${bill.movement}
   AND moved.FInterID=CASE WHEN e.FSourceTranType=${bill.movement} THEN e.FSourceInterID WHEN corrected.FSourceTranType=${bill.movement} THEN corrected.FSourceInterID END
  ${sales ? `LEFT JOIN (${notedLines}) noted ON noted.fid=e.FInterID AND noted.entry=e.FEntryID` : ''}
  LEFT JOIN dbo.${bill.order} o ON o.FInterID=${sales ? 'COALESCE(NULLIF(e.FOrderInterID,0),NULLIF(corrected.FOrderInterID,0),noted.order_fid)' : 'COALESCE(NULLIF(e.FOrderInterID,0),NULLIF(corrected.FOrderInterID,0))'}
  GROUP BY e.FInterID) made ON made.FInterID=i.FInterID
LEFT JOIN (SELECT e.FInterID,billed.FCustomer,MIN(billed.FID) AS FID FROM dbo.${bill.invoice}Entry e
  JOIN dbo.t_RP_Contact billed ON billed.FRP=${bill.settlement.rp} AND billed.FType=${type} AND billed.FInvoiceID=e.FSourceInterID
  WHERE e.FSourceTranType IN (${red}) AND e.FSourceInterID>0 GROUP BY e.FInterID,billed.FCustomer HAVING COUNT(DISTINCT billed.FID)=1
 ) origin ON origin.FInterID=i.FInterID AND origin.FCustomer=c.FCustomer
-- Kingdee puts the invoice's or receipt's own salesperson or buyer on its entry
LEFT JOIN dbo.t_Emp staff ON staff.FItemID=c.FEmployee
LEFT JOIN dbo.t_Settle method ON method.FItemID=${sales ? 'i.FSettleID' : 'made.settle_id'}
WHERE ${of.where} AND CONVERT(varchar(7),c.FFincDate,23) IN (${monthsIn(months)})`
	};
};

const Months = Schema.fromJsonString(
	Schema.Array(
		Schema.StructWithRest(
			Schema.Struct({
				book: Schema.Literals(['sales', 'purchasing', 'accrual']),
				month: Schema.String.check(Schema.isPattern(/^\d{4}-\d{2}$/)),
				n: Schema.Number
			}),
			[Schema.Record(Schema.String, Schema.Unknown)]
		)
	)
);
const Settlements = Schema.fromJsonString(
	Schema.Array(Schema.Struct({ on: Schema.String, amount: Schema.String }))
);
const Offsets = Schema.fromJsonString(
	Schema.Array(Schema.Struct({ on: Schema.String, against: Schema.String, amount: Schema.String }))
);
/** The entries a setting leaves out of the account, by their Kingdee ids. */
const leftOut = (value: string | null | undefined, column: string) => {
	const ids = value?.trim() ? [...new Set(value.split(',').map((part) => part.trim()))].sort() : [];
	if (ids.length > 100 || ids.some((id) => !/^[1-9]\d{0,9}$/.test(id) || Number(id) > 2147483647))
		throw new SourceRowInvalid({ column, reason: 'Name at most 100 entries by their Kingdee ids' });
	return ids;
};
/** Control characters a hand-keyed number or name carries would break the line it is told in. */
const clean = (value: string | null) => value?.replace(/\p{Cc}/gu, ' ').trim() || null;

export const testAccounts = Effect.fnUntraced(function* (
	ctx: DatabaseContext,
	direction: Direction,
	account: string
) {
	const side = { direction, left: [] };
	yield* readNativeRows(ctx, checkpoint([side]), { account });
	// SQL Server checks every table, column and SELECT permission even where no row is returned
	yield* readNativeRows(ctx, entriesRead(side, ['1900-01']), { account });
});

export const readAccounts = Effect.fnUntraced(function* (
	instance: InstanceId<'kingdee'>,
	cursor: Json | null,
	ctx: SyncCtx<'kingdee'>,
	unchanged: boolean
) {
	const set = {
		sales: ctx.configuration.receivablesAccount?.trim(),
		purchasing: ctx.configuration.payablesAccount?.trim()
	};
	const sides = yield* checked(() => [
		...(set.sales
			? [
					{
						direction: 'sales' as const,
						left: leftOut(
							ctx.configuration.receivablesExcludedContacts,
							'receivablesExcludedContacts'
						)
					}
				]
			: []),
		...(set.purchasing
			? [
					{
						direction: 'purchasing' as const,
						left: leftOut(ctx.configuration.payablesExcludedContacts, 'payablesExcludedContacts')
					}
				]
			: [])
	]);
	if (sides.length === 0) return { rows: [], cursor, more: false };
	const accountsOf = (configuration: unknown) => [
		...(set.sales ? [kingdeeReceivablesAccount(configuration)] : []),
		...(set.purchasing ? [kingdeePayablesAccount(configuration)] : [])
	];
	const [account, ...others] = new Set(accountsOf(ctx.configuration));
	if (!account || others.length > 0)
		return yield* new SourceUnavailable({
			reason: 'Balances require one verified account identity for receivables and payables'
		});
	// one ledger per account set: what the last read proved stands while nothing changed here
	if (!unchanged || cursor === null)
		yield* oneLedgerPerAccount(
			ctx,
			instance,
			(configuration) => accountsOf(configuration).some((one) => one === account),
			'Read balances on just one Kingdee ledger per account set'
		);
	const base = yield* checked(() => currency(ctx.configuration.baseCurrency));
	// the terms date what has no plan: a change to them reads every month again
	const rules = yield* kingdeeSettlementRules(ctx.configuration);
	const [state] = yield* readNativeRows(ctx, checkpoint(sides), { account });
	if (!state)
		return yield* new SourceRowInvalid({
			column: '$result',
			reason: 'The balances checkpoint returned no row'
		});
	const now = yield* checked(
		() =>
			new Map(
				Schema.decodeUnknownSync(Months)(text(state, 'months')).map(
					({ book, month, n, ...sums }) => [
						`${month}:${book}`,
						{ n, digest: JSON.stringify([n, sums]) }
					]
				)
			)
	);
	const answer = yield* readMonths({
		cursor,
		protocol: 'kingdee-accounts-v2',
		account,
		scope: sha256_hex(
			JSON.stringify([base, rules, sides.map((side) => entriesRead(side, []).sql)])
		),
		now,
		page: 800,
		gone: deleted,
		waits: (months) =>
			`Balances of ${months.join(', ')} name an order, a party or payment terms that are not here yet. They are read again.`,
		read: Effect.fnUntraced(function* (page) {
			const asked = (book: string) =>
				page.flatMap((key) => (key.endsWith(`:${book}`) ? [key.slice(0, 7)] : []));
			const native = (yield* Effect.forEach(sides, (side) => {
				const months = asked(side.direction);
				return months.length === 0
					? Effect.succeed([])
					: Effect.map(readNativeRows(ctx, entriesRead(side, months), { account }), (rows) =>
							rows.map((row) => ({ direction: side.direction, row }))
						);
			})).flat();
			const accrued =
				asked('accrual').length === 0
					? []
					: yield* readNativeRows(ctx, accrualsRead(asked('accrual')), { account });
			const floors = yield* orderFloors(
				ctx,
				instance,
				sides.map((side) => side.direction)
			);
			const orders = yield* ordersHere(
				ctx,
				instance,
				native.flatMap(({ row }) => nullableText(row, 'order') ?? [])
			);
			const parties = yield* partiesHere(
				ctx,
				instance,
				native.map(({ row }) => text(row, 'party'))
			);
			const settlements = yield* settlementsHere(
				ctx,
				instance,
				native.flatMap(({ row }) => nullableText(row, 'settlement_code') ?? [])
			);
			const held: string[] = [];
			yield* ctx.query.account_entries(
				{
					name: 'row',
					where: {
						source: { eq: instance },
						or: page.map((key) => {
							const { from, until } = stepRange('month', PlainDate(`${key.slice(0, 7)}-01`));
							const accrual = key.endsWith(':accrual');
							return {
								direction: {
									eq: key.endsWith(':sales') ? ('sales' as const) : ('purchasing' as const)
								},
								kind: accrual ? { eq: 'accrual' as const } : { ne: 'accrual' as const },
								dated_on: { gte: from, lt: until }
							};
						})
					},
					limit: 1000
				},
				function* (batch) {
					held.push(...batch.map(({ external_code }) => external_code));
				}
			);
			return {
				held,
				found: yield* checked(() => [
					...native.map(({ direction, row }) =>
						accountEntry(direction, row, { orders, parties, settlements, floors }, rules, base)
					),
					...accrued.map((row) => accrual(row, base))
				])
			};
		})
	});
	return exactId(state, 'strange') === '0'
		? answer
		: {
				...answer,
				health: {
					state: 'attention' as const,
					code: 'accountsIncomplete',
					message: `${exactId(state, 'strange')} Kingdee balances or settlements are of no kind or day this report knows, and are left out.`
				}
			};
});

type Found = {
	readonly month: string;
	readonly whole: boolean;
	readonly row: Pick<
		StoredRow<'account_entries'>,
		| 'external_code'
		| 'direction'
		| 'kind'
		| 'party'
		| 'reference'
		| 'dated_on'
		| 'due_on'
		| 'settlement'
		| 'delivered_on'
		| 'staff_name'
		| 'order'
		| 'currency'
		| 'remaining'
		| 'settled_on'
		| 'settlements'
		| 'reverses'
		| 'offsets'
		| 'standalone'
		| 'audited'
	> & { readonly $id: string };
};
const none = {
	party: null,
	due_on: null,
	settlement: null,
	delivered_on: null,
	staff_name: null,
	order: null,
	settled_on: null,
	settlements: [],
	reverses: null,
	offsets: null,
	standalone: false,
	audited: true
};
function accrual(row: SqlRow, base: ReturnType<typeof currency>): Found {
	const month = text(row, 'month');
	const external_code = `accrual:${month}`;
	return {
		month: `${month}:accrual`,
		whole: true,
		row: {
			...none,
			$id: external_code,
			external_code,
			direction: 'purchasing' as const,
			kind: 'accrual' as const,
			reference: month,
			dated_on: PlainDate(`${month}-01`),
			currency: base,
			remaining: Decimal.text(columns(row).decimal('amount'), currencyDigits(base))
		}
	};
}
function accountEntry(
	direction: Direction,
	row: SqlRow,
	here: {
		readonly orders: Effect.Success<ReturnType<typeof ordersHere>>;
		readonly parties: Effect.Success<ReturnType<typeof partiesHere>>;
		readonly settlements: Effect.Success<ReturnType<typeof settlementsHere>>;
		readonly floors: OrderFloors;
	},
	rules: typeof SettlementRules.Type,
	base: ReturnType<typeof currency>
): Found {
	const external_code = exactId(row, 'entry');
	const kind = new Map<string, 'invoice' | 'expense' | 'receipt' | 'payment'>(
		Object.entries(kinds[direction])
	).get(exactId(row, 'type'));
	const dated_on = sourceDate(row, 'dated_on');
	const reference = clean(text(row, 'reference'));
	if (!kind || !dated_on || !reference)
		throw new SourceRowInvalid({
			column: 't_RP_Contact',
			reason: 'Expected a dated invoice, expense, receipt or payment with its number'
		});
	const order = nullableText(row, 'order');
	const party = here.parties.get(text(row, 'party')) ?? null;
	const held = order === null ? null : (here.orders.get(`${direction}:${order}`) ?? null);
	// KIS names "no settlement method" `*`
	const terms = [clean(nullableText(row, 'settlement'))].find((name) => name !== '*') ?? null;
	const settlement_code = nullableText(row, 'settlement_code') ?? '';
	const settlement = here.settlements.get(settlement_code) ?? null;
	const delivered_on = sourceDate(row, 'delivered_on');
	const rule = kind === 'invoice' ? rules[settlement_code] : undefined;
	const r = columns(row);
	const parts = Schema.decodeUnknownSync(Settlements)(r.text('settlements', '[]')).map(
		({ on, amount }) => ({ on: PlainDate(on), amount })
	);
	const offsets = Schema.decodeUnknownSync(Offsets)(r.text('offsets', '[]')).map(
		({ on, against, amount }) => ({ on: PlainDate(on), against, amount })
	);
	return {
		month: `${dated_on.slice(0, 7)}:${direction}`,
		whole:
			party !== null &&
			(order === null || held !== null || here.floors.before(direction, order)) &&
			(terms === null || settlement !== null),
		row: {
			...none,
			$id: external_code,
			external_code,
			direction,
			kind,
			party,
			reference,
			dated_on,
			// the posted schedule wins; the order's terms date what has none
			due_on:
				sourceDate(row, 'due_on') ??
				(!rule
					? null
					: direction === 'sales'
						? termDueOn(rule, terms, dated_on, delivered_on)
						: settlementDate(dated_on, rule.creditDays, rule.fromMonthEnd)),
			settlement,
			delivered_on,
			staff_name: clean(nullableText(row, 'staff_name')),
			order: held,
			currency: base,
			remaining: Decimal.text(r.decimal('remaining'), currencyDigits(base)),
			settled_on: parts.at(-1)?.on ?? null,
			settlements: parts,
			reverses: nullableText(row, 'reverses'),
			offsets: offsets.length > 0 ? offsets : null,
			standalone: r.bool('standalone'),
			audited: r.bool('audited')
		}
	};
}
