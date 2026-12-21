// What was bought, line by line, as it was ordered: with the duty and import VAT Kingdee's own list shares out.
import { BigDecimal, Effect } from 'effect';
import type { ReadAnswer } from '@norbital-ai/fuselage';
import { currencyDigits, fixedDecimal } from '../purchase-listing.js';
import { readOrderLines, readOrdersOfKingdee } from './orders.js';
import { readAllPages, readRelatedKeys, type ReportReader } from './reader.js';
import type { TradeDays } from './trade.js';
import { decimal, type TradeLine } from './trade-line.js';

const headRead = {
	source_purchase_orders: {
		fields: ['source', 'period', 'currency', 'expense_notice'],
		source: { fields: ['name'] },
		limit: 500
	}
} as const;
const periodRead = ({ from, to }: TradeDays) =>
	({
		source_purchase_orders: {
			where: from === null ? {} : { period: { gte: from.slice(0, 7), lte: to.slice(0, 7) } },
			fields: ['source', 'period', 'currency', 'entries'],
			limit: 500
		}
	}) as const;
type Period = ReadAnswer<ReturnType<typeof periodRead>>['source_purchase_orders']['rows'][number];

/** Customs duty and import VAT a ledger holds that no order of the list carries. */
export type BorderNotice = {
	readonly currency: string;
	readonly unattached_rows: number;
	readonly unattached_amount: string;
	readonly before_start_rows: number;
	readonly before_start_amount: string;
};

const entryLines = (
	periods: readonly Period[],
	{ from, to }: TradeDays,
	related: ReadonlySet<string>,
	held: Effect.Success<ReturnType<typeof readOrdersOfKingdee>>
) =>
	periods.flatMap((period) => {
		const digits = currencyDigits(period.currency);
		const money = (value: BigDecimal.BigDecimal) => fixedDecimal(value, digits);
		return period.entries.flatMap((entry): TradeLine[] => {
			if (from !== null && (entry.ordered_on < from || entry.ordered_on > to)) return [];
			const order = held.get(`${period.source}:${entry.order_id}`);
			const line = order?.lines.find(({ source_entry_id }) => source_entry_id === entry.entry_id);
			const { invoice_amount, net_amount, vat_amount, paid_amount } = entry;
			return [
				{
					$id: `${period.source}:${entry.order_id}:${entry.entry_id}`,
					order: order?.id ?? null,
					order_number: entry.order_number,
					ordered_on: entry.ordered_on,
					party_name: entry.supplier_name ?? '',
					related_party: related.has(`${period.source}:${entry.supplier_id}`),
					staff_name: order?.owner_name ?? '',
					model: entry.product_spec ?? '',
					product_category: entry.product_category ?? null,
					unit: entry.unit ?? '',
					quantity: entry.quantity,
					currency: entry.currency ?? period.currency,
					// Kingdee's list names the amount with tax alone; the order held here splits it
					net: line?.net ?? null,
					tax: line?.tax ?? null,
					total: entry.amount ?? null,
					moved_qty: entry.received_qty,
					unmoved_qty: fixedDecimal(
						BigDecimal.subtract(decimal(entry.quantity), decimal(entry.received_qty)),
						3
					),
					moved_on: entry.last_received_on ?? null,
					invoice_numbers: entry.invoice_numbers ?? '',
					invoiced_on: entry.invoiced_on ?? null,
					billed_currency: period.currency,
					invoiced: invoice_amount ?? null,
					paid: paid_amount ?? null,
					unpaid:
						invoice_amount == null || paid_amount == null
							? null
							: money(BigDecimal.subtract(decimal(invoice_amount), decimal(paid_amount))),
					terms: entry.settlement ?? null,
					due_on: entry.due_on ?? null,
					payment: entry.payment_status ?? null,
					paid_on: entry.paid_on ?? null,
					note: entry.note ?? null,
					duty: entry.duty ?? null,
					// its VAT is the invoices' own and the share of what customs charged: the invoices' is in `invoiced`
					import_vat:
						vat_amount == null
							? null
							: importVat(vat_amount, invoice_amount ?? null, net_amount ?? null, money)
				}
			];
		});
	});
const importVat = (
	vat: string,
	invoiced: string | null,
	net: string | null,
	money: (value: BigDecimal.BigDecimal) => string
) => {
	const invoices =
		invoiced === null || net === null
			? BigDecimal.fromBigInt(0n)
			: BigDecimal.subtract(decimal(invoiced), decimal(net));
	const atBorder = BigDecimal.subtract(decimal(vat), invoices);
	return BigDecimal.isZero(atBorder) ? null : money(atBorder);
};

/** The purchase lines ordered in `range`: from each ledger's own list where it has one, else from the orders here. */
export const readPurchaseOrderLines = <E>(
	reader: ReportReader<E>,
	range: TradeDays,
	may: { readonly orders: boolean }
) =>
	Effect.gen(function* () {
		const request = periodRead(range).source_purchase_orders;
		const [heads, periods, related] = yield* Effect.all(
			[
				readAllPages((after) =>
					Effect.map(
						reader.query({
							source_purchase_orders: {
								...headRead.source_purchase_orders,
								...(after ? { after } : {})
							}
						}),
						(page) => page.source_purchase_orders
					)
				),
				readAllPages((after) =>
					Effect.map(
						reader.query({ source_purchase_orders: { ...request, ...(after ? { after } : {}) } }),
						(page) => page.source_purchase_orders
					)
				),
				readRelatedKeys(reader)
			],
			{ concurrency: 3 }
		);
		const covered = [...new Set(heads.flatMap(({ source }) => source?.id ?? []))];
		const [held, own] = yield* Effect.all(
			[
				may.orders
					? readOrdersOfKingdee(
							reader,
							'purchasing',
							periods.flatMap(({ source, entries }) =>
								entries.map(({ order_id }) => ({ ledger: source, fid: order_id }))
							)
						)
					: Effect.succeed(new Map<string, never>()),
				may.orders
					? readOrderLines(reader, 'purchasing', range, covered)
					: Effect.succeed<readonly TradeLine[]>([])
			],
			{ concurrency: 2 }
		);
		// a ledger writes its notice on one of its months
		const notices = heads.flatMap(({ currency, expense_notice }): BorderNotice[] =>
			expense_notice ? [{ currency, ...expense_notice }] : []
		);
		const lines = [...entryLines(periods, range, related, held), ...own].toSorted(
			(x, y) =>
				y.ordered_on.localeCompare(x.ordered_on) || x.order_number.localeCompare(y.order_number)
		);
		return { lines, notices };
	});
