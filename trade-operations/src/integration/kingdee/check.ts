import { Effect, Schema } from 'effect';
import {
	kingdeeCreditAccount,
	kingdeeInvoiceAnalysisAccount,
	kingdeePayablesAccount,
	kingdeePurchaseListingAccount,
	kingdeeReceivablesAccount,
	kingdeeStockAvailabilityAccount,
	kingdeeStockLotCostAccount
} from './configuration.js';
import { query, SourceRowInvalid, type DatabaseContext } from './polling.js';

/** Tables Kingdee gives a native row version: any row written moves the newest, any row deleted the count. */
const versioned = {
	ICPurchase: 'FOperDate',
	ICSale: 'FOperDate',
	ICStockBill: 'FOperDate',
	POOrder: 'FOperDate',
	SEOrder: 'FOperDate',
	t_Account: 'FModifyTime',
	t_Currency: 'FModifyTime',
	t_Item: 'FModifyTime',
	t_Organization: 'FModifyTime',
	t_RP_Contact: 'FModifyTime',
	t_RP_NewReceiveBill: 'FModifyTime',
	t_Settle: 'FModifyTime',
	t_Stock: 'FModifyTime',
	t_Supplier: 'FModifyTime'
} as const;
/**
 * Tables without one: every row's checksum, beside the exact totals of the figures they hold, since a checksum alone can
 * take two decimals for one another.
 */
const summed = {
	ICCreditField: [],
	ICCreditObject: ['FAmount'],
	ICCreditOption: [],
	ICExpenses: [],
	ICExpensesEntry: ['FAmount', 'FStdAmount'],
	ICHookRelations: ['FHookQty', 'FHookAmount'],
	ICInventory: ['FQty'],
	ICOrderAlter: [],
	ICPurchaseEntry: ['FQty', 'FAmount', 'FTaxAmount'],
	ICSaleEntry: ['FQty', 'FAmount', 'FTaxAmount', 'FAllAmount'],
	ICStockBillEntry: ['FQty', 'FAmount', 'FConsignAmount'],
	POOrderEntry: ['FQty', 'FStockQty', 'FAllAmount'],
	SEOrderEntry: ['FQty', 'FStockQty', 'FAllAmount'],
	t_Balance: ['FEndBalance'],
	t_Emp: [],
	t_ICItem: [],
	t_RP_ARPBill: ['FAmount', 'FRemainAmount'],
	t_RP_ARPBillEntry: ['famount', 'FRemainAmount'],
	t_RP_NewCheckInfo: ['FCheckAmount'],
	t_RP_Plan_Ap: ['FAmount', 'FRemainAmount'],
	t_RP_Plan_Ar: ['FAmount', 'FRemainAmount'],
	t_Rp_BegData: ['FAmount', 'FRemainAmount'],
	t_Rp_BegDataEntry: ['FAmount', 'FRemainAmount'],
	t_SystemProfile: [],
	t_User: [],
	t_rp_ARBillOfSH: ['FReceiveAmount', 'FSettleAmount', 'FRemainAmount'],
	t_rp_CheckEntry: ['FCheckAmount']
} as const satisfies Record<string, readonly string[]>;
type Table = keyof typeof versioned | keyof typeof summed;
/** The general ledger is large, and only this account's rows of it are read. */
const only: { readonly [T in Table]?: string } = {
	t_Balance: "FAccountID IN (SELECT FAccountID FROM dbo.t_Account WHERE FNumber='2202.03')"
};

const orders = [
	'SEOrder',
	'SEOrderEntry',
	'POOrder',
	'POOrderEntry'
] as const satisfies readonly Table[];
const moves = ['ICStockBill', 'ICStockBillEntry'] as const satisfies readonly Table[];
const invoices = [
	'ICSale',
	'ICSaleEntry',
	'ICPurchase',
	'ICPurchaseEntry'
] as const satisfies readonly Table[];
const goods = ['t_ICItem', 't_Item'] as const satisfies readonly Table[];
const credit = [
	'ICCreditField',
	'ICCreditObject',
	'ICCreditOption',
	...moves,
	'ICSale',
	'ICSaleEntry',
	't_Currency',
	't_Organization',
	't_RP_ARPBill',
	't_RP_ARPBillEntry',
	't_RP_NewReceiveBill',
	't_RP_Plan_Ar',
	't_Rp_BegData',
	't_Rp_BegDataEntry',
	't_SystemProfile',
	't_rp_ARBillOfSH'
] as const satisfies readonly Table[];
const headers = [
	...orders,
	...moves,
	't_Currency',
	't_Emp',
	't_Item',
	't_Organization',
	't_Settle',
	't_Supplier'
] as const satisfies readonly Table[];

/** The Kingdee tables each feed reads. */
export const reads = {
	'account_entries.kingdee': [
		...orders,
		...moves,
		...invoices,
		't_Account',
		't_Balance',
		't_Emp',
		't_RP_Contact',
		't_RP_NewCheckInfo',
		't_RP_Plan_Ap',
		't_RP_Plan_Ar',
		't_Settle',
		't_rp_CheckEntry'
	],
	'brands.kingdee': ['t_Item'],
	'contacts.kingdee': ['t_Item', 't_Organization', 't_Supplier'],
	'credit_controls.kingdee': credit,
	'credit_releases.kingdee': [...credit, 'SEOrder', 't_Settle', 't_User'],
	'credit_snapshots.kingdee': credit,
	'kingdee_directories.kingdee': ['t_Currency', 't_Emp', 't_Settle', 't_User'],
	'order_amendments.kingdee': ['ICOrderAlter'],
	'order_groups.kingdee': headers,
	'order_lines.kingdee': headers,
	'orders.kingdee': headers,
	'packagings.kingdee': ['t_Item'],
	'parties.kingdee': ['t_Item', 't_Organization', 't_Supplier'],
	'products.kingdee': goods,
	'settlements.kingdee': ['t_Settle'],
	'source_lot_costs.kingdee': [...moves, ...goods, 'ICInventory'],
	'source_payments.kingdee': [
		'SEOrder',
		'SEOrderEntry',
		...moves,
		...invoices,
		't_Currency',
		't_RP_Contact',
		't_RP_NewCheckInfo',
		't_RP_NewReceiveBill',
		't_rp_CheckEntry'
	],
	'source_purchase_orders.kingdee': [
		'POOrder',
		'POOrderEntry',
		...moves,
		...goods,
		'ICExpenses',
		'ICExpensesEntry',
		'ICHookRelations',
		'ICPurchase',
		'ICPurchaseEntry',
		't_Currency',
		't_RP_Contact',
		't_RP_NewCheckInfo',
		't_RP_NewReceiveBill',
		't_RP_Plan_Ap',
		't_Settle',
		't_Supplier',
		't_rp_CheckEntry'
	],
	'source_stock_commitments.kingdee': [...orders, ...goods],
	'stock_balance_history.days': [...moves, ...goods, 'ICInventory', 't_SystemProfile'],
	'stock_snapshots.kingdee': [...moves, ...goods, 'ICInventory'],
	'trade_lines.kingdee': [...orders, ...moves, ...invoices, 't_Currency', 't_Item'],
	'transactions.kingdee': [
		...orders,
		...moves,
		...invoices,
		...goods,
		't_Currency',
		't_RP_Contact',
		't_RP_NewCheckInfo',
		't_RP_Plan_Ap',
		't_RP_Plan_Ar',
		't_Settle',
		't_rp_CheckEntry'
	],
	'warehouses.kingdee': ['t_Item', 't_Stock']
} as const satisfies Record<string, readonly Table[]>;
type Feed = keyof typeof reads;

/** A feed the connection has not set up reads nothing, so its tables are not asked for. */
const setUp: { readonly [F in Feed]?: (configuration: unknown) => boolean } = {
	'account_entries.kingdee': (at) =>
		kingdeeReceivablesAccount(at) !== null || kingdeePayablesAccount(at) !== null,
	'credit_controls.kingdee': (at) => kingdeeCreditAccount(at) !== null,
	'credit_releases.kingdee': (at) => kingdeeCreditAccount(at) !== null,
	'credit_snapshots.kingdee': (at) => kingdeeCreditAccount(at) !== null,
	'source_lot_costs.kingdee': (at) => kingdeeStockLotCostAccount(at) !== null,
	'source_purchase_orders.kingdee': (at) => kingdeePurchaseListingAccount(at) !== null,
	'source_stock_commitments.kingdee': (at) => kingdeeStockAvailabilityAccount(at) !== null,
	'stock_balance_history.days': (at) => kingdeeStockAvailabilityAccount(at) !== null,
	'trade_lines.kingdee': (at) => kingdeeInvoiceAnalysisAccount(at) !== null
};

const isVersioned = (table: Table): table is keyof typeof versioned => table in versioned;
const stampOf = (table: Table) => {
	// Include SUM(BINARY_CHECKSUM(versionCol)) on versioned tables so out-of-order commits of older rowversions are
	// still caught on the next tick per table without needing to blast all 23 feeds whenever an unrelated SQL Server
	// transaction is open (`MIN_ACTIVE_ROWVERSION() <= @@DBTS`).
	const parts = isVersioned(table)
		? [
				'COUNT_BIG(*)',
				`CONVERT(varchar(16),CONVERT(binary(8),MAX(${versioned[table]})),2)`,
				`COALESCE(SUM(CAST(BINARY_CHECKSUM(${versioned[table]}) AS bigint)),0)`
			]
		: [
				'COUNT_BIG(*)',
				'SUM(CAST(BINARY_CHECKSUM(*) AS bigint))',
				...summed[table].map((figure) => `SUM(${figure})`)
			];
	const where = only[table];
	return `SELECT '${table}' AS name,CONCAT(${parts.join(",':',")}) AS stamp FROM dbo.${table}${where === undefined ? '' : ` WHERE ${where}`}`;
};
/**
 * One statement over every table named: how each stands, and which database this is. While a Kingdee write is still open
 * (its row version handed out, its rows not yet to be read) the feeds stop short of it, so nothing is `settled`.
 */
export const checkStatement = (tables: readonly Table[]) => `/* kingdee-check */
SELECT LOWER(CONVERT(varchar(36),database_guid))+'/'+LOWER(CONVERT(varchar(36),recovery_fork_guid)) AS account,
 (SELECT name,stamp FROM (${tables.map(stampOf).join('\nUNION ALL ')}) AS tables FOR JSON PATH) AS tables,
 CASE WHEN MIN_ACTIVE_ROWVERSION()>@@DBTS THEN 1 ELSE 0 END AS settled
FROM sys.database_recovery_status WHERE database_id=DB_ID()`;

const Answer = Schema.Struct({
	account: Schema.String,
	settled: Schema.Number,
	tables: Schema.fromJsonString(
		Schema.Array(Schema.Struct({ name: Schema.String, stamp: Schema.String }))
	)
});
/**
 * What each feed's tables look like now: one question instead of one per feed. A feed left out of the answer is read. The
 * day is part of every stamp, since what is overdue, and which days have closed, move with it.
 */
export const checkKingdee = Effect.fnUntraced(function* (
	ctx: DatabaseContext & { readonly configuration: unknown; readonly today: string }
) {
	const feeds = Object.keys(reads)
		.filter((feed): feed is Feed => feed in reads)
		.filter((feed) => setUp[feed]?.(ctx.configuration) ?? true);
	const tables = [...new Set<Table>(feeds.flatMap((feed) => reads[feed]))].sort();
	const [row] = yield* query(ctx, {
		op: 'call',
		procedure: { schema: 'sys', name: 'sp_executesql' },
		max_rows: 1,
		arguments: { stmt: checkStatement(tables), params: '' }
	});
	const seen = yield* Schema.decodeUnknownEffect(Answer)(row).pipe(
		Effect.mapError((cause) => new SourceRowInvalid({ column: '$check', reason: String(cause) }))
	);
	const stamps = new Map(seen.tables.map(({ name, stamp }) => [name, stamp]));
	return Object.fromEntries(
		feeds.map((feed) => [
			feed,
			[seen.account, ctx.today, ...reads[feed].map((table) => stamps.get(table))].join('|')
		])
	);
});
