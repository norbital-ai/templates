import { BigDecimal, Effect } from 'effect';
import type { InstanceId, SyncCtx, Json } from '@norbital-ai/fuselage';
import { kingdeeInvoiceAnalysisAccount } from './configuration.js';
import {
	exactId,
	flag,
	inChunks,
	isoCurrency,
	nullableText,
	sourceDate,
	text
} from './order-source.js';
import {
	columns,
	Instant,
	readSource,
	SourceRowInvalid,
	SourceUnavailable,
	type SqlRow
} from './polling.js';
import { preserveSource, removedLines } from './reconciliation.js';
import type { SourceProjection } from './sql.js';
import { numeric } from '../../lib/commercial.js';

const ref = (tableAlias: string, name: string) => ({ tableAlias, name });
const field = (tableAlias: string, name: string) => ({ column: ref(tableAlias, name) });
const join = (
	kind: 'left' | 'inner',
	name: string,
	alias: string,
	left: ReturnType<typeof ref>,
	key: string
) => ({ kind, table: { schema: 'dbo', name }, alias, on: [{ left, right: ref(alias, key) }] });
const fields = {
	detail_id: field('line', 'FDetailID'),
	entry_id: field('line', 'FEntryID'),
	reference: field('invoice', 'FBillNo'),
	invoiced_on: field('invoice', 'FDate'),
	checked_on: field('invoice', 'FCheckDate'),
	cancelled: field('invoice', 'FCancellation'),
	invoice_type: field('invoice', 'FTranType'),
	sign: field('invoice', 'FROB'),
	currency: field('denomination', 'FNumber'),
	customer: field('customer', 'FName'),
	customer_id: field('invoice', 'FCustID'),
	customer_region: field('region', 'FName'),
	product_code: field('line', 'FItemID'),
	product: field('product', 'FName'),
	product_category: field('category', 'FName'),
	employee: field('employee', 'FName'),
	employee_id: field('invoice', 'FEmpID'),
	unit: field('unit', 'FName'),
	quantity: field('line', 'FQty'),
	net: field('line', 'FAmount'),
	gross: field('line', 'FAllAmount'),
	tax: field('line', 'FTaxAmount')
};

/** ICSale has no branch column. The verified ledger covers all invoice lines, including deliveries without a Trade order.
 * Sales analysis prefers an accessible linked fact with the same ledger and FDetailID. The ledger copy never pays commission. */
export const invoiceAnalysisProjection: SourceProjection = {
	table: { schema: 'dbo', name: 'ICSale' },
	alias: 'invoice',
	key: 'detail_id',
	columns: Object.keys(fields),
	fields,
	rowversion: 'FOperDate',
	joins: [
		join('inner', 'ICSaleEntry', 'line', ref('invoice', 'FInterID'), 'FInterID'),
		join('left', 't_Currency', 'denomination', ref('invoice', 'FCurrencyID'), 'FCurrencyID'),
		join('left', 't_Organization', 'customer', ref('invoice', 'FCustID'), 'FItemID'),
		{
			...join('left', 't_SubMessage', 'region', ref('customer', 'FRegionID'), 'FInterID'),
			where: { FTypeID: 26 }
		},
		join('left', 't_Item', 'product', ref('line', 'FItemID'), 'FItemID'),
		join('left', 't_ICItem', 'product_detail', ref('line', 'FItemID'), 'FItemID'),
		{
			...join('left', 't_Item', 'category', ref('product_detail', 'FComCategoryID'), 'FItemID'),
			where: { FItemClassID: 2037 }
		},
		join('left', 't_Item', 'unit', ref('line', 'FUnitID'), 'FItemID'),
		join('left', 't_Emp', 'employee', ref('invoice', 'FEmpID'), 'FItemID')
	],
	filters: [
		{ field: ref('invoice', 'FTranType'), op: 'in', value: [80, 86] },
		{ field: ref('invoice', 'FDate'), op: 'gte', value: '20250101' }
	],
	dates: ['invoiced_on', 'checked_on'],
	decimals: ['quantity', 'net', 'gross', 'tax'],
	texts: ['detail_id', 'entry_id', 'customer_id', 'employee_id', 'product_code', 'sign']
};

function invoiceFact(row: SqlRow, observedAt: string) {
	const business_on = sourceDate(row, 'invoiced_on');
	const sign = text(row, 'sign');
	if (!business_on || (sign !== '1' && sign !== '-1'))
		throw new SourceRowInvalid({
			column: 'ICSale',
			reason: 'Expected a dated invoice with a verified red or blue sign'
		});
	const r = columns(row);
	const quantity = r.decimal('quantity');
	const net = r.decimal('net', null);
	const gross = r.decimal('gross', null);
	// The measured type-86 entries carry money in FAmount while FAllAmount is zero.
	const tax =
		exactId(row, 'invoice_type') === '86' || net === null || gross === null
			? r.decimal('tax', null)
			: BigDecimal.subtract(gross, net);
	return {
		external_code: `invoice-only:${exactId(row, 'detail_id')}`,
		kind: 'invoice_only' as const,
		reference: `${text(row, 'reference')}/${exactId(row, 'entry_id')}`,
		business_on,
		source_updated_at: Instant(observedAt),
		unit: nullableText(row, 'unit') ?? '',
		quantity: new Intl.NumberFormat('en', {
			useGrouping: false,
			minimumFractionDigits: quantity.scale,
			maximumFractionDigits: quantity.scale
		}).format(numeric(BigDecimal.format(quantity))),
		currency: isoCurrency(row),
		net_amount:
			net === null
				? null
				: new Intl.NumberFormat('en', {
						useGrouping: false,
						minimumFractionDigits: net.scale,
						maximumFractionDigits: net.scale
					}).format(numeric(BigDecimal.format(net))),
		tax_amount:
			tax === null
				? null
				: new Intl.NumberFormat('en', {
						useGrouping: false,
						minimumFractionDigits: tax.scale,
						maximumFractionDigits: tax.scale
					}).format(numeric(BigDecimal.format(tax))),
		source_dimensions: {
			customer: nullableText(row, 'customer'),
			customer_id: nullableText(row, 'customer_id'),
			customer_region: nullableText(row, 'customer_region'),
			product_code: nullableText(row, 'product_code'),
			product: nullableText(row, 'product'),
			product_category:
				nullableText(row, 'product_category') === '*'
					? null
					: nullableText(row, 'product_category'),
			employee: nullableText(row, 'employee'),
			employee_id: nullableText(row, 'employee_id')
		},
		active: sourceDate(row, 'checked_on') !== null && !flag(row, 'cancelled')
	};
}

export const readInvoiceAnalysis = Effect.fnUntraced(function* (
	instance: InstanceId<'kingdee'>,
	cursor: Json | null,
	ctx: SyncCtx<'kingdee'>,
	unchanged: boolean
) {
	if (!ctx.configuration.invoiceAnalysisAccount?.trim()) return { rows: [], cursor, more: false };
	const account = kingdeeInvoiceAnalysisAccount(ctx.configuration);
	if (account === null)
		return yield* new SourceUnavailable({
			reason: 'Invoice analysis requires a verified database and recovery fork identity'
		});
	// one ledger per account set: what the last read proved stands while nothing changed here
	if (!unchanged || cursor === null) {
		const { sys_integration: ledgers } = yield* ctx.query({
			sys_integration: { where: { integration: { eq: 'kingdee' } }, fields: ['configuration'] }
		});
		if (
			ledgers.rows.some(
				(ledger) =>
					ledger.id !== instance && kingdeeInvoiceAnalysisAccount(ledger.configuration) === account
			)
		)
			return yield* new SourceUnavailable({
				reason: 'Enable account-wide invoice analysis on just one Kingdee ledger per account set'
			});
	}
	const page = yield* readSource(
		invoiceAnalysisProjection,
		cursor,
		ctx,
		invoiceFact,
		preserveSource({
			model: 'source_sales_lines',
			instance,
			projection: invoiceAnalysisProjection,
			ctx,
			account
		}),
		account,
		100
	);
	// A full listing already checks missing keys at its end. Only changed headers need a
	// second lookup for lines removed from the bill. Avoid a large OR query per snapshot page.
	if (!page.rows.some((row) => row.$version !== undefined)) return page;
	// an invoice Kingdee saved again has new lines: the ones it had leave
	const read = new Set(page.rows.map((row) => row.external_code));
	const bills = [
		...new Set(
			page.rows.flatMap((row) =>
				'reference' in row ? [row.reference.slice(0, row.reference.lastIndexOf('/'))] : []
			)
		)
	];
	const kept = (yield* Effect.forEach(
		inChunks(bills),
		(chunk) =>
			ctx.query({
				source_sales_lines: {
					where: {
						source: { eq: instance },
						kind: { eq: 'invoice_only' },
						active: { eq: true },
						or: chunk.map((bill) => ({ reference: { like: `${bill}/%` } }))
					},
					fields: ['external_code'],
					limit: 10_000
				}
			}),
		{ concurrency: 'unbounded' }
	)).flatMap(({ source_sales_lines }) => source_sales_lines.rows);
	const missing = kept.flatMap(({ external_code }) =>
		read.has(external_code) ? [] : [external_code]
	);
	return {
		...page,
		rows: [...page.rows, ...(yield* removedLines(ctx, invoiceAnalysisProjection, account, missing))]
	};
});
