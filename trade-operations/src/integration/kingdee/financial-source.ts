import { bills, directionsOf, type Bill } from './bills.js';
import { BigDecimal, Effect, Predicate } from 'effect';
import type { CurrencyCode, PlainDate, StoredRow, Id, Json } from '@norbital-ai/fuselage';
import {
	erpId,
	isoCurrency,
	quietOwnedPage,
	readOrderGraph,
	selectByIds,
	type NativeProjection,
	type OrderSourceContext
} from './order-source.js';
import {
	columns,
	currency,
	Instant,
	SourceRowInvalid,
	SourceUnavailable,
	type SqlRow
} from './polling.js';
import { kingdeeDeliveryCostAccount } from './configuration.js';
import { numeric } from '../../lib/commercial.js';

const invalid = (column: string, reason: string): never => {
	throw new SourceRowInvalid({ column, reason });
};
const checked = <A>(read: () => A) =>
	Effect.try({
		try: read,
		catch: (cause) =>
			cause instanceof SourceRowInvalid
				? cause
				: new SourceRowInvalid({ column: '$row', reason: String(cause) })
	});
const id = (row: SqlRow, name: string): string => {
	const value = row[name];
	if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) return String(value);
	if (typeof value === 'string' && /^\d+$/.test(value.trim()))
		return BigInt(value.trim()).toString();
	return invalid(name, 'Expected an exact nonnegative Kingdee identifier');
};
const text = (row: SqlRow, name: string): string => {
	const value = columns(row).text(name).trim();
	return value || invalid(name, 'Required source text is empty');
};
type Owner = {
	readonly order: Id<'orders'>;
	readonly currency: string;
};
type FinancialLine = {
	readonly entryId: string;
	readonly detailId: string;
	readonly unit: string;
	readonly quantity: BigDecimal.BigDecimal;
	readonly lotNumber: string | null;
	readonly netAmount: BigDecimal.BigDecimal | null;
	readonly grossAmount: BigDecimal.BigDecimal | null;
	readonly costAmount?: BigDecimal.BigDecimal | null;
	readonly localLine: { readonly id: string };
	readonly upstream: {
		readonly kind?: 'delivery' | 'order';
		readonly fid: string;
		readonly entryId: string;
	} | null;
};
export type FinancialDocument = {
	readonly fid: string;
	readonly reference: string;
	readonly issuedOn: PlainDate;
	readonly currency: string;
	readonly status: 'issued' | 'void';
	readonly owner: Owner;
	readonly lines: readonly FinancialLine[];
	readonly split?: boolean;
};
type SalesFact = Pick<
	StoredRow<'source_sales_lines'>,
	| 'external_code'
	| 'order'
	| 'order_line'
	| 'kind'
	| 'reference'
	| 'business_on'
	| 'source_updated_at'
	| 'unit'
	| 'quantity'
	| 'currency'
	| 'lot_number'
	| 'unit_cost'
	| 'booked_cost'
	| 'booked_cost_currency'
	| 'net_amount'
	| 'tax_amount'
	| 'freight'
	| 'active'
>;

/** A red document reverses both quantity and money; every part must share one sign and tax may not exceed gross. */
const signedAmounts = (
	quantity: BigDecimal.BigDecimal | null,
	net: BigDecimal.BigDecimal | null,
	gross: BigDecimal.BigDecimal | null
): boolean => {
	if (quantity !== null && BigDecimal.isZero(quantity)) return false;
	if (net === null || gross === null) return true;
	if (BigDecimal.isNegative(net) !== BigDecimal.isNegative(gross)) return false;
	return BigDecimal.isGreaterThanOrEqualTo(BigDecimal.abs(gross), BigDecimal.abs(net));
};
/** Invoice money belongs to its exact delivery line; matching only product or local line would double-count split deliveries. */
export function mapSalesFacts(
	deliveries: readonly FinancialDocument[],
	invoices: readonly FinancialDocument[],
	observedAt: string,
	costCurrency?: CurrencyCode
): readonly (SalesFact & { readonly $id: string })[] {
	const observed = Instant(observedAt);
	const deliveryLines = new Map<string, { delivery: FinancialDocument; line: FinancialLine }>(
		deliveries.flatMap((delivery) =>
			delivery.lines.map((line) => [`${delivery.fid}:${line.entryId}`, { delivery, line }] as const)
		)
	);
	const billedByDelivery = new Map<string, FinancialLine[]>();
	const invoiceFacts = invoices
		.filter((invoice) => invoice.status === 'issued')
		.flatMap((invoice) =>
			invoice.lines.map((line) => {
				const directFromOrder = line.upstream?.kind === 'order';
				const key =
					line.upstream && !directFromOrder ? `${line.upstream.fid}:${line.upstream.entryId}` : '';
				const source = directFromOrder ? undefined : deliveryLines.get(key);
				if (
					!directFromOrder &&
					(!source ||
						invoice.owner.order !== source.delivery.owner.order ||
						invoice.currency !== source.delivery.currency ||
						line.localLine.id !== source.line.localLine.id ||
						line.unit !== source.line.unit)
				)
					return invalid('FSourceEntryID', 'Invoice evidence has no matching owned delivery line');
				const net = line.netAmount;
				const gross = line.grossAmount;
				if (
					!signedAmounts(line.quantity, net, gross) ||
					(net !== null && BigDecimal.isNegative(line.quantity) !== BigDecimal.isNegative(net))
				)
					return invalid(
						'FAmount',
						'Source invoice amounts have an unsupported sign or tax relationship'
					);
				if (source) {
					const billed = billedByDelivery.get(key) ?? [];
					billed.push(line);
					billedByDelivery.set(key, billed);
				}
				const tax = net !== null && gross !== null ? BigDecimal.subtract(gross, net) : null;
				const external = `invoice:${invoice.fid}:${line.detailId}`;
				const fact: SalesFact & { $id: string } = {
					$id: external,
					external_code: external,
					order: invoice.owner.order,
					order_line: line.localLine.id,
					kind: 'invoice',
					reference: `${invoice.reference}/${line.entryId}`,
					business_on: invoice.issuedOn,
					source_updated_at: observed,
					unit: line.unit,
					quantity: new Intl.NumberFormat('en', {
						useGrouping: false,
						minimumFractionDigits: line.quantity.scale,
						maximumFractionDigits: line.quantity.scale
					}).format(numeric(BigDecimal.format(line.quantity))),
					currency: currency(invoice.currency),
					lot_number: source ? source.line.lotNumber : line.lotNumber,
					unit_cost: null,
					booked_cost: null,
					booked_cost_currency: null,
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
					freight: null,
					active: true
				};
				return { key, fact, deliveryLine: source?.line ?? null };
			})
		);
	const billedQuantities = new Map(
		[...billedByDelivery].map(([key, lines]) => [
			key,
			BigDecimal.sumAll(lines.map((line) => line.quantity))
		])
	);
	const invoiced = invoiceFacts.map(({ key, fact, deliveryLine }) => {
		const quantity = billedQuantities.get(key);
		if (
			!costCurrency ||
			deliveryLine === null ||
			deliveryLine.costAmount == null ||
			!quantity ||
			BigDecimal.isZero(deliveryLine.quantity)
		)
			return fact;
		if (
			BigDecimal.isGreaterThan(BigDecimal.abs(quantity), BigDecimal.abs(deliveryLine.quantity)) ||
			(!BigDecimal.isZero(quantity) &&
				BigDecimal.isNegative(quantity) !== BigDecimal.isNegative(deliveryLine.quantity))
		)
			return fact;
		return {
			...fact,
			booked_cost: new Intl.NumberFormat('en', {
				useGrouping: false,
				minimumFractionDigits: 10,
				maximumFractionDigits: 10
			}).format(
				numeric(
					BigDecimal.format(
						BigDecimal.scale(
							BigDecimal.round(
								BigDecimal.divideUnsafe(
									BigDecimal.multiply(
										deliveryLine.costAmount,
										BigDecimal.fromStringUnsafe(fact.quantity)
									),
									deliveryLine.quantity
								),
								{ scale: 10 }
							),
							10
						)
					)
				)
			),
			booked_cost_currency: costCurrency
		};
	});
	const shipmentFacts = deliveries.flatMap((delivery) =>
		delivery.lines.map((line): SalesFact & { $id: string } => {
			if (delivery.currency !== delivery.owner.currency || BigDecimal.isZero(line.quantity))
				return invalid('FQty', 'An owned delivery requires a quantity and its order currency');
			const returned = BigDecimal.isNegative(line.quantity);
			if (
				returned &&
				((line.netAmount !== null && BigDecimal.isPositive(line.netAmount)) ||
					(line.grossAmount !== null && BigDecimal.isPositive(line.grossAmount)))
			)
				return invalid('FAmount', 'A return requires negative money with its negative quantity');
			const billed = billedByDelivery.get(`${delivery.fid}:${line.entryId}`) ?? [];
			const complete =
				billed.length > 0 &&
				BigDecimal.equals(
					BigDecimal.sumAll(billed.map((entry) => entry.quantity)),
					line.quantity
				) &&
				billed.every((entry) => entry.netAmount !== null && entry.grossAmount !== null);
			// billed money when its invoices cover the line; an unbilled return keeps the signed money it carries
			const net = complete
				? BigDecimal.sumAll(billed.flatMap((entry) => entry.netAmount ?? []))
				: returned
					? line.netAmount
					: null;
			const gross = complete
				? BigDecimal.sumAll(billed.flatMap((entry) => entry.grossAmount ?? []))
				: returned
					? line.grossAmount
					: null;
			if (!signedAmounts(null, net, gross))
				return invalid(
					'FAmount',
					'Source invoice amounts have an unsupported sign or tax relationship'
				);
			const external = `${returned ? 'return' : 'shipment'}:${delivery.fid}:${line.entryId}`;
			const booked = costCurrency ? (line.costAmount ?? null) : null;
			const tax = net !== null && gross !== null ? BigDecimal.subtract(gross, net) : null;
			return {
				$id: external,
				external_code: external,
				order: delivery.owner.order,
				order_line: line.localLine.id,
				kind: returned ? 'return' : 'shipment',
				reference: `${delivery.reference}/${line.entryId}`,
				business_on: delivery.issuedOn,
				source_updated_at: observed,
				unit: line.unit,
				quantity: new Intl.NumberFormat('en', {
					useGrouping: false,
					minimumFractionDigits: line.quantity.scale,
					maximumFractionDigits: line.quantity.scale
				}).format(numeric(BigDecimal.format(line.quantity))),
				currency: currency(delivery.currency),
				lot_number: line.lotNumber,
				unit_cost: null,
				booked_cost:
					booked === null
						? null
						: new Intl.NumberFormat('en', {
								useGrouping: false,
								minimumFractionDigits: booked.scale,
								maximumFractionDigits: booked.scale
							}).format(numeric(BigDecimal.format(booked))),
				booked_cost_currency: booked === null ? null : (costCurrency ?? null),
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
				freight: null,
				active: delivery.status === 'issued'
			};
		})
	);
	return [...shipmentFacts, ...invoiced];
}

const idsSql = "(SELECT n.value('.', 'nvarchar(100)') FROM @ids.nodes('/ids/id') AS keys(n))";
/**
 * What each invoice's own AR or AP item settled. An entry's `FInvoiceID` may name the other side of an offset, and an
 * opening balance's an invoice that shares its number: only the item under the header says whose settlement it is, and
 * `FBillID` its document. KIS stores each link twice, invoice→receipt and receipt→invoice: only the invoice side is read.
 */
const paymentProjection = ({ settlement, invoice }: Bill): NativeProjection => ({
	sql: `/* kingdee-settlement-entries */
SELECT RIGHT(REPLICATE('0',20)+CONVERT(varchar(20),ce.FDetailID),20) AS __key,
 CONVERT(varchar(30),ce.FDetailID) AS detail_id,CONVERT(varchar(30),ce.FInterID) AS check_id,
 CONVERT(varchar(30),ce.FType_SRC) AS source_type,
 CONVERT(varchar(30),ce.FBillID) AS invoice_id,CONVERT(varchar(30),ce.FEntryID) AS invoice_entry,
 CONVERT(varchar(30),ce.FBillID_SRC) AS receipt_id,
 CONVERT(varchar(10),checkhead.FCheckDate,23) AS settled_on,CONVERT(varchar(10),receipt.FDate,23) AS received_on,CONVERT(varchar(100),checkhead.FCheckAmountFor) AS amount,
 CONVERT(varchar(100),ce.FCheckAmountFor) AS entry_amount,cur.FNumber AS currency,
 CONVERT(varchar(30),contact.FInvoiceID) AS contact_invoice,
 receipt.FNumber AS receipt_reference,counterpart.FBillNo AS counterpart_reference,
 CASE WHEN receipt.FChecker>0 AND receipt.FCurrencyID=contact.FCurrencyID
   AND receipt.FDate<DATEADD(day,1,CONVERT(date,checkhead.FCheckDate))
   AND ISNULL(checkhead.FDiscountFor,0)=0 AND ISNULL(receipt.FDiscountAmountFor,0)=0
   AND ISNULL(receipt.FSettleDiscountFor,0)=0 AND ISNULL(receipt.FAdjustAmount,0)=0
   AND receipt.FReceiveAmountFor=receipt.FAmountFor THEN 1 ELSE 0 END AS verified_cash,
 CONVERT(varchar(30),receipt.FRP) AS receipt_direction
FROM dbo.t_rp_CheckEntry ce
JOIN dbo.t_RP_NewCheckInfo checkhead ON checkhead.FInterID=ce.FInterID
JOIN dbo.t_RP_Contact contact ON contact.FID=checkhead.FContactID AND contact.FType=ce.FType
LEFT JOIN dbo.t_RP_NewReceiveBill receipt ON ce.FType_SRC=${settlement.source} AND receipt.FBillID=ce.FBillID_SRC
LEFT JOIN dbo.${invoice} counterpart ON ce.FType_SRC=${settlement.type} AND ce.FIsinit_SRC=0 AND counterpart.FInterID=ce.FBillID_SRC
LEFT JOIN dbo.t_Currency cur ON cur.FCurrencyID=contact.FCurrencyID
WHERE contact.FRP=${settlement.rp} AND contact.FType=${settlement.type} AND contact.FInvoiceID IN ${idsSql}`
});
type PaymentFact = Pick<
	StoredRow<'source_payments'>,
	| 'external_code'
	| 'order'
	| 'kind'
	| 'reference'
	| 'offset_against'
	| 'settled_on'
	| 'received_on'
	| 'source_updated_at'
	| 'currency'
	| 'amount'
	| 'allocations'
	| 'active'
> & { readonly invoiceFid: string; readonly split?: boolean; readonly $id: string };

/**
 * What each settlement settled of this ledger's orders, entry by entry: an invoice's entries add up to what Kingdee
 * itself calls settled. Several receipts may settle one invoice, and a credit note may offset it: each of the two then
 * has a settlement of its own.
 */
export function mapPayments(
	rows: readonly SqlRow[],
	invoices: readonly FinancialDocument[],
	observedAt: string,
	bill: Bill
): readonly PaymentFact[] {
	const { rp, type, source } = bill.settlement;
	const observed = Instant(observedAt);
	const money = (row: SqlRow, name: string) => {
		const value = columns(row).decimal(name);
		const scale =
			new Intl.NumberFormat('en', {
				style: 'currency',
				currency: isoCurrency(row)
			}).resolvedOptions().maximumFractionDigits ?? 2;
		if (!BigDecimal.equals(BigDecimal.round(value, { scale }), value))
			return invalid('FCheckAmount', 'The settlement amount exceeds its currency precision');
		return value;
	};
	const result: PaymentFact[] = [];
	for (const [checkId, entries] of Map.groupBy(rows, (row) => id(row, 'check_id'))) {
		const first = entries[0];
		if (!first) continue;
		const invoiceId = id(first, 'contact_invoice');
		const slices = invoices.filter((candidate) => candidate.fid === invoiceId);
		const isSplit = slices.length > 1 || slices[0]?.split === true;
		if (slices.some((s) => s.status === 'void'))
			return invalid(
				'FCancellation',
				'A present receipt allocation against a void invoice requires a verified reversal policy'
			);
		const amount = money(first, 'amount');
		const settledOn = columns(first).date('settled_on');
		const settled = new Map<
			string,
			{
				readonly slice: FinancialDocument;
				/** The receipt it came from; `null` for an offset. */
				readonly receipt: string | null;
				readonly received_on: PlainDate | null;
				readonly allocations: { line: string; gross: string; amount: string }[];
				readonly reference: string;
				/** The invoices an offset settled against: a credit note's, or the credit notes an invoice's. */
				readonly counterparts: ReadonlySet<string>;
				readonly amount: BigDecimal.BigDecimal;
			}
		>();
		const seen = new Set<string>();
		let total = BigDecimal.fromBigInt(0n);
		for (const row of entries) {
			const detail = id(row, 'detail_id');
			if (seen.has(detail)) return invalid('FDetailID', 'Duplicate settlement detail');
			seen.add(detail);
			const offset = id(row, 'source_type') === String(type);
			if (!offset && id(row, 'source_type') !== String(source))
				return invalid('FType_SRC', 'A settlement entry is neither a receipt nor an offset');
			if (
				id(row, 'contact_invoice') !== invoiceId ||
				id(row, 'invoice_id') !== invoiceId ||
				(!offset && id(row, 'receipt_direction') !== String(rp))
			)
				return invalid('FContactID', 'Settlement, AR invoice and receipt identities do not agree');
			if (
				!BigDecimal.equals(columns(row).decimal('amount'), amount) ||
				columns(row).date('settled_on') !== settledOn
			)
				return invalid('FCheckAmount', 'Settlement header changed during the source read');
			const part = money(row, 'entry_amount');
			total = BigDecimal.sum(total, part);
			const invoiceEntry = id(row, 'invoice_entry');
			const slice = slices.find((s) => s.lines.some((line) => line.entryId === invoiceEntry));
			if (!slice) {
				// another order's share of the invoice
				if (isSplit) continue;
				return slices.length === 0
					? invalid(
							'FInvoiceID',
							'A settlement header contains an invoice without one verified owned order'
						)
					: invalid('FEntryID', 'Settlement detail has no verified owned invoice line');
			}
			if (isoCurrency(row) !== slice.currency)
				return invalid('FCurrencyID', 'A settlement is in another currency than its invoice');
			const reference = `${offset ? slice.reference : text(row, 'receipt_reference')}/${checkId}`;
			const key = `${slice.owner.order}:${offset ? 'offset' : id(row, 'receipt_id')}`;
			const held = settled.get(key);
			const allocations = held?.allocations ?? [];
			if (!offset && bill.direction === 'sales') {
				if (id(row, 'verified_cash') !== '1')
					return invalid(
						'verified_cash',
						'Verify receipt audit, currency, date and any non-cash deductions'
					);
				const matched = slice.lines.filter((line) => line.entryId === invoiceEntry);
				const line = matched[0];
				if (!line || matched.length !== 1 || line.grossAmount === null)
					return invalid('FEntryID', 'A receipt requires one priced invoice detail');
				allocations.push({
					line: `invoice:${slice.fid}:${line.detailId}`,
					gross: BigDecimal.format(line.grossAmount),
					amount: BigDecimal.format(part)
				});
			}
			settled.set(key, {
				slice,
				allocations,
				receipt: held ? held.receipt : offset ? null : id(row, 'receipt_id'),
				received_on: held ? held.received_on : columns(row).date('received_on', null),
				reference,
				counterparts: new Set([
					...(held?.counterparts ?? []),
					...(offset ? [columns(row).text('counterpart_reference', '').trim()].filter(Boolean) : [])
				]),
				amount: held ? BigDecimal.sum(held.amount, part) : part
			});
		}
		if (!BigDecimal.equals(total, amount))
			return invalid('FCheckAmount', 'The settlement entries do not add up to their header');
		const receipts = new Set([...settled.values()].map(({ receipt }) => receipt));
		const named = receipts.size > 1 || receipts.has(null);
		for (const {
			slice,
			receipt,
			received_on,
			reference,
			counterparts,
			allocations,
			amount: value
		} of settled.values()) {
			if (BigDecimal.isZero(value)) continue;
			const external = [
				bill.ids.settlement,
				checkId,
				...(named ? [receipt ?? 'offset'] : []),
				...(isSplit ? [slice.owner.order] : [])
			].join(':');
			result.push({
				$id: external,
				external_code: external,
				order: slice.owner.order,
				invoiceFid: slice.fid,
				allocations: allocations.length ? allocations : null,
				...(isSplit ? { split: true } : {}),
				kind:
					receipt === null
						? 'offset'
						: BigDecimal.isNegative(value)
							? 'refund'
							: bill.ids.settlement,
				reference,
				offset_against: counterparts.size ? [...counterparts].sort().join(', ') : null,
				settled_on: settledOn,
				received_on,
				source_updated_at: observed,
				currency: currency(slice.currency),
				amount: new Intl.NumberFormat('en', {
					useGrouping: false,
					minimumFractionDigits: value.scale,
					maximumFractionDigits: value.scale
				}).format(numeric(BigDecimal.format(value))),
				active: true
			});
		}
	}
	return result;
}

/** The receipts against this ledger's sales invoices, or the payments against its purchase invoices. */
export const readPaymentSource = Effect.fnUntraced(function* (
	instance: Id<'sys_integration'>,
	cursor: Json | null,
	ctx: OrderSourceContext,
	unchanged: boolean
) {
	// a settlement waits for its invoice to arrive or change here; one aggregate instead of loading all invoices
	const invoicesHere = Effect.suspend(() =>
		ctx.query({
			transactions: {
				where: { source: { eq: instance }, kind: { eq: 'invoice' } },
				aggregate: { count: true, max: ['updated_at'] }
			}
		})
	).pipe(
		Effect.map(
			({ transactions }) =>
				`received:offsets:${transactions.count ?? 0}:${transactions.max?.updated_at ?? ''}`
		)
	);
	// Re-read owned settlements once when the cursor predates the day the money of a receipt came in.
	const namesReceipts =
		Predicate.hasProperty(cursor, 'token') &&
		typeof cursor.token === 'string' &&
		cursor.token.includes('|received:');
	const graph = yield* readOrderGraph(
		directionsOf(ctx.configuration),
		instance,
		namesReceipts ? cursor : null,
		ctx,
		unchanged,
		undefined,
		invoicesHere
	);
	if (graph === null) return quietOwnedPage(cursor);
	if (graph.affected.size === 0 && graph.invoices.length === 0) return yield* graph.page([]);
	const facts: { readonly bill: Bill; readonly fact: PaymentFact }[] = [];
	for (const bill of Object.values(bills)) {
		const owned = graph.invoices.filter(
			(invoice): invoice is typeof invoice & { readonly status: 'issued' | 'void' } =>
				invoice.owner.direction === bill.direction && invoice.status !== 'draft'
		);
		const complete = yield* selectByIds(
			ctx,
			paymentProjection(bill),
			owned.map((invoice) => invoice.fid)
		);
		const mapped = yield* checked(() => {
			const byFid = Map.groupBy(owned, (invoice) => invoice.fid);
			return [...Map.groupBy(complete, (row) => id(row, 'check_id'))].flatMap(
				([checkId, entries]) => {
					try {
						return mapPayments(entries, owned, graph.observedAt, bill);
					} catch (cause) {
						if (!(cause instanceof SourceRowInvalid)) throw cause;
						const owners = [
							...new Set(
								entries.flatMap((row) =>
									(byFid.get(String(row['invoice_id'])) ?? []).map((inv) => inv.owner.order)
								)
							)
						];
						if (!owners.length) throw cause;
						for (const owner of owners) graph.held.add(owner);
						graph.issues.push({ document: `settlement ${checkId}`, column: cause.column });
						return [];
					}
				}
			);
		});
		facts.push(...mapped.map((fact) => ({ bill, fact })));
	}
	const factOrderIds = [...new Set(facts.map(({ fact }) => fact.order))];
	const invoices: Pick<StoredRow<'transactions'>, 'id' | 'erp_id' | 'order'>[] = [];
	if (factOrderIds.length > 0)
		yield* ctx.query(
			{
				transactions: {
					where: {
						source: { eq: instance },
						kind: { eq: 'invoice' },
						order: { in: factOrderIds }
					},
					fields: ['erp_id', 'order'],
					limit: 1000
				}
			},
			function* (batch) {
				invoices.push(...batch);
			}
		);
	const current = yield* checked(() =>
		facts
			.flatMap(({ bill, fact: { invoiceFid, split, ...fact } }) => {
				const orderInvoices = invoices.filter((candidate) => candidate.order === fact.order);
				const erp = erpId(
					orderInvoices.map((row) => row.erp_id),
					bill.ids.invoice,
					invoiceFid,
					fact.order,
					split
				);
				const invoice = orderInvoices.find((candidate) => candidate.erp_id === erp);
				if (!invoice) {
					graph.held.add(fact.order);
					graph.issues.push({
						document: `settlement ${fact.external_code}`,
						column: 'invoice counterpart'
					});
					return [];
				}
				return [{ ...fact, invoice: invoice.id }];
			})
			.filter((fact) => !graph.held.has(fact.order))
	);
	const affectedIds = [...graph.affected];
	const previous: Pick<
		StoredRow<'source_payments'>,
		'id' | 'external_code' | 'active' | 'order'
	>[] = [];
	if (affectedIds.length > 0)
		yield* ctx.query(
			{
				source_payments: {
					where: {
						source: { eq: instance },
						active: { eq: true },
						order: { in: affectedIds }
					},
					fields: ['external_code', 'active', 'order'],
					limit: 1000
				}
			},
			function* (batch) {
				previous.push(...batch);
			}
		);
	const present = new Set(current.map((fact) => fact.external_code));
	const rows = [
		...current,
		...previous
			.filter(
				(row) =>
					row.active &&
					!present.has(row.external_code) &&
					row.order !== null &&
					graph.affected.has(row.order) &&
					!graph.held.has(row.order)
			)
			.map((row) => ({ $id: row.external_code, external_code: row.external_code, active: false }))
	];
	return yield* graph.page<(typeof rows)[number]>(rows);
});

export const readSalesFactSource = Effect.fnUntraced(function* (
	instance: Id<'sys_integration'>,
	cursor: Json | null,
	ctx: OrderSourceContext,
	unchanged: boolean
) {
	const costAccount = kingdeeDeliveryCostAccount(ctx.configuration);
	if (ctx.configuration.deliveryCostAccount?.trim() && costAccount === null)
		return yield* new SourceUnavailable({
			reason: 'Booked delivery cost requires a verified account identity'
		});
	const costCurrency = costAccount
		? yield* checked(() => currency(ctx.configuration.baseCurrency))
		: undefined;
	// The cursor's token remembers the cost account it read with. Switching booked cost on, or to another account,
	// reads every owned order's documents once more, as the feed's first read did, so retained deliveries gain it. A
	// cursor from before hand-entered invoices were linked does too.
	const costing = `noted:${costAccount ?? ''}`;
	const token =
		Predicate.hasProperty(cursor, 'token') && typeof cursor.token === 'string' ? cursor.token : '';
	const graph = yield* readOrderGraph(
		['sales'],
		instance,
		token.slice(token.indexOf('|') + 1) === costing ? cursor : null,
		ctx,
		unchanged,
		costAccount ?? undefined,
		Effect.succeed(costing)
	);
	if (graph === null) return quietOwnedPage(cursor);
	const facts = yield* checked(() =>
		mapSalesFacts(
			graph.deliveries.filter(
				(doc): doc is typeof doc & { readonly status: 'issued' | 'void' } => doc.status !== 'draft'
			),
			graph.invoices.filter(
				(doc): doc is typeof doc & { readonly status: 'issued' | 'void' } => doc.status !== 'draft'
			),
			graph.observedAt,
			costCurrency
		)
	);
	if (graph.affected.size === 0 && facts.length === 0) return yield* graph.page([]);
	const salesLineFields = [
		'external_code',
		'order',
		'source_updated_at',
		'active',
		'booked_cost_currency'
	] as const;
	const affectedIds = [...graph.affected];
	const previousById = new Map<
		string,
		Pick<StoredRow<'source_sales_lines'>, 'id' | (typeof salesLineFields)[number]>
	>();
	if (affectedIds.length > 0)
		yield* ctx.query(
			{
				source_sales_lines: {
					where: { source: { eq: instance }, order: { in: affectedIds } },
					fields: salesLineFields,
					limit: 1000
				}
			},
			function* (batch) {
				for (const row of batch) previousById.set(row.id, row);
			}
		);
	const seenCodes = new Set([...previousById.values()].map((row) => row.external_code));
	const missingFactCodes = [
		...new Set(facts.map((fact) => fact.external_code).filter((code) => !seenCodes.has(code)))
	];
	// a line is unique by its code: one row at most per missing code
	if (missingFactCodes.length > 0) {
		const { source_sales_lines: extra } = yield* ctx.query({
			source_sales_lines: {
				where: {
					source: { eq: instance },
					order: { is_null: false },
					external_code: { in: missingFactCodes }
				},
				fields: salesLineFields,
				limit: missingFactCodes.length
			}
		});
		for (const row of extra.rows) previousById.set(row.id, row);
	}
	const previous = { rows: [...previousById.values()] };
	yield* checked(() => {
		for (const fact of facts) {
			const old = previous.rows.find((candidate) => candidate.external_code === fact.external_code);
			if (
				old?.booked_cost_currency &&
				fact.booked_cost_currency &&
				old.booked_cost_currency !== fact.booked_cost_currency
			)
				return invalid(
					'baseCurrency',
					'The verified denomination of retained delivery costs changed'
				);
			if (old && (old.order !== fact.order || old.source_updated_at > fact.source_updated_at))
				return invalid('FSourceEntryID', 'Source evidence cannot change its original order');
		}
	});
	const present = new Set(facts.map((fact) => fact.external_code));
	const rows = [
		...facts,
		...previous.rows
			.filter(
				(row) =>
					row.active &&
					!present.has(row.external_code) &&
					row.order !== null &&
					graph.affected.has(row.order) &&
					!graph.held.has(row.order)
			)
			.map((row) => ({ $id: row.external_code, external_code: row.external_code, active: false }))
	];
	return yield* graph.page<(typeof rows)[number]>(rows);
});
