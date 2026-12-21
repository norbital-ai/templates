// An order's lines and how far each has got, out of the orders held here: the same for a sale and a purchase.
import { BigDecimal, Effect } from 'effect';
import { PlainDate, type Id, type ReadAnswer, type Row } from '@norbital-ai/fuselage';
import { historyFrom } from '../history.js';
import { currencyDigits, fixedDecimal, purchasePaymentStatus } from '../purchase-listing.js';
import { readAllPages, readNamed, type ReportReader } from './reader.js';
import type { TradeDays, TradeDirection } from './trade.js';
import { decimal, type TradeLine } from './trade-line.js';

const ZERO = BigDecimal.fromBigInt(0n);
/** The last of some days; `null` where there is none. */
export const latest = (days: readonly (PlainDate | null)[]) =>
	days.reduce<PlainDate | null>((last, day) => (day && (!last || day > last) ? day : last), null);
/** Kingdee's `*` is no settlement method at all. */
const termsOf = (name: string | null | undefined) => (name && name !== '*' ? name : null);

const ordersRead = (
	direction: TradeDirection,
	days: TradeDays,
	covered: readonly Id<'sys_integration'>[]
) =>
	({
		orders: {
			where: {
				direction: { eq: direction },
				linked: { eq: true },
				voided: { eq: false },
				...(days.from === null ? {} : { ordered_on: { gte: days.from, lte: days.to } }),
				// a ledger whose own list is read is left to it, but for the years before that list begins
				...(covered.length
					? {
							or: [
								{ not: { ledger: { in: covered } } },
								{ ordered_on: { lt: PlainDate.unsafe(historyFrom) } }
							]
						}
					: {})
			},
			fields: [
				'number',
				'ordered_on',
				'currency',
				'ledger',
				'party',
				'owner_name',
				'contract_remarks'
			],
			party: { fields: ['name', 'related_party'] },
			payment_terms: { fields: ['name'] },
			lines: {
				fields: [
					'product',
					'product_name',
					'product_spec',
					'unit',
					'quantity',
					'shipped_quantity',
					'net',
					'tax',
					'total'
				]
			},
			transactions: {
				fields: ['kind', 'reference', 'status', 'issued_on', 'due_on', 'total', 'items']
			},
			order_by: [{ ordered_on: 'desc' }, { number: 'asc' }],
			limit: 500
		}
	}) as const;
type Order = ReadAnswer<ReturnType<typeof ordersRead>>['orders']['rows'][number];
type Payment = Pick<Row<'source_payments'>, 'invoice' | 'amount' | 'settled_on'>;

/** `amount` over some lines by their weight, to the cent: the last takes what rounding leaves, so it adds up again. */
const shareOut = (
	amount: BigDecimal.BigDecimal,
	weights: readonly BigDecimal.BigDecimal[],
	digits: number
) => {
	const whole = BigDecimal.sumAll(weights);
	let left = amount;
	return weights.map((weight, index) => {
		const share =
			index === weights.length - 1
				? left
				: BigDecimal.isZero(whole)
					? ZERO
					: decimal(
							fixedDecimal(
								BigDecimal.divideUnsafe(BigDecimal.multiply(amount, weight), whole),
								digits
							)
						);
		left = BigDecimal.subtract(left, share);
		return share;
	});
};

type Billed = {
	readonly invoice: Order['transactions'][number];
	readonly quantity: BigDecimal.BigDecimal;
	readonly billed: BigDecimal.BigDecimal;
	readonly paid: BigDecimal.BigDecimal;
	/** 0 nothing paid, 1 part of it, 2 all of it; `null` for an invoice of nothing. */
	readonly status: 0 | 1 | 2 | null;
};
/** What each line was billed and paid: an invoice's own amount, over its lines by what each comes to. */
function billedByLine(order: Order, paid: ReadonlyMap<string, BigDecimal.BigDecimal>) {
	const byLine = new Map<string, Billed[]>();
	const lines = new Map(order.lines.map((line) => [String(line.id), line]));
	const digits = currencyDigits(order.currency);
	for (const invoice of order.transactions) {
		if (invoice.status !== 'issued' || invoice.kind !== 'invoice') continue;
		const items = (invoice.items ?? []).filter((item) => lines.has(item.order_line_id));
		if (items.length === 0) continue;
		const total = decimal(invoice.total);
		const settled = paid.get(invoice.id) ?? ZERO;
		const known = items.every((item) => item.net_amount != null);
		const weights = items.map((item) => {
			const line = lines.get(item.order_line_id);
			const ordered = decimal(line?.quantity);
			return known
				? decimal(item.net_amount)
				: BigDecimal.isZero(ordered)
					? ZERO
					: BigDecimal.divideUnsafe(
							BigDecimal.multiply(decimal(line?.net), decimal(item.quantity)),
							ordered
						);
		});
		const billed = shareOut(total, weights, digits);
		const paidShares = shareOut(settled, weights, digits);
		const status = BigDecimal.isZero(total)
			? null
			: BigDecimal.isZero(settled)
				? 0
				: BigDecimal.isLessThan(BigDecimal.abs(settled), BigDecimal.abs(total))
					? 1
					: 2;
		for (const [index, item] of items.entries()) {
			const held = byLine.get(item.order_line_id) ?? [];
			held.push({
				invoice,
				quantity: decimal(item.quantity),
				billed: billed[index] ?? ZERO,
				paid: paidShares[index] ?? ZERO,
				status
			});
			byLine.set(item.order_line_id, held);
		}
	}
	return byLine;
}

export function orderLines(
	orders: readonly Order[],
	categories: ReadonlyMap<string, string | null>,
	payments: readonly Payment[]
): TradeLine[] {
	const paid = new Map<string, BigDecimal.BigDecimal>();
	const paidOn = new Map<string, PlainDate | null>();
	for (const { invoice, amount, settled_on } of payments) {
		if (!invoice) continue;
		paid.set(invoice, BigDecimal.sum(paid.get(invoice) ?? ZERO, decimal(amount)));
		paidOn.set(invoice, latest([paidOn.get(invoice) ?? null, settled_on]));
	}
	return orders.flatMap((order) => {
		const digits = currencyDigits(order.currency);
		const bills = billedByLine(order, paid);
		const moved = new Map<string, { quantity: BigDecimal.BigDecimal; on: PlainDate | null }>();
		for (const { kind, status, issued_on, items } of order.transactions)
			if (kind === 'delivery' && status === 'issued')
				for (const item of items ?? []) {
					const held = moved.get(item.order_line_id);
					moved.set(item.order_line_id, {
						quantity: BigDecimal.sum(held?.quantity ?? ZERO, decimal(item.quantity)),
						on: latest([held?.on ?? null, issued_on])
					});
				}
		return order.lines.map((line): TradeLine => {
			const held = moved.get(line.id);
			// Kingdee's own count holds goods sent without a delivery too
			const movedQty = line.shipped_quantity
				? decimal(line.shipped_quantity)
				: (held?.quantity ?? ZERO);
			const billed = bills.get(line.id) ?? [];
			const statuses = billed.flatMap(({ status }) => (status === null ? [] : [status]));
			const invoiced = BigDecimal.sumAll(billed.map((one) => one.billed));
			const settled = BigDecimal.sumAll(billed.map((one) => one.paid));
			const money = (value: BigDecimal.BigDecimal) =>
				billed.length ? fixedDecimal(value, digits) : null;
			return {
				$id: line.id,
				order: order.id,
				order_number: order.number,
				ordered_on: order.ordered_on,
				party_name: order.party?.name ?? '',
				related_party: order.party?.related_party ?? false,
				staff_name: order.owner_name ?? '',
				model: line.product_spec || line.product_name,
				product_category: categories.get(line.product) ?? null,
				unit: line.unit,
				quantity: line.quantity,
				currency: order.currency,
				net: line.net,
				tax: line.tax,
				total: line.total,
				moved_qty: fixedDecimal(movedQty, 3),
				unmoved_qty: fixedDecimal(BigDecimal.subtract(decimal(line.quantity), movedQty), 3),
				moved_on: held?.on ?? null,
				invoice_numbers: [...new Set(billed.map(({ invoice }) => invoice.reference))].join(', '),
				invoiced_on: latest(billed.map(({ invoice }) => invoice.issued_on)),
				billed_currency: order.currency,
				invoiced: money(invoiced),
				paid: money(settled),
				unpaid: money(BigDecimal.subtract(invoiced, settled)),
				terms: termsOf(order.payment_terms?.name),
				due_on: latest(billed.map(({ invoice }) => invoice.due_on)),
				payment: purchasePaymentStatus(
					billed.length,
					statuses.length ? Math.min(...statuses) : null,
					statuses.length ? Math.max(...statuses) : null,
					fixedDecimal(BigDecimal.sumAll(billed.map(({ quantity }) => quantity)), 3),
					line.quantity,
					money(invoiced)
				),
				paid_on: latest(billed.map(({ invoice }) => paidOn.get(invoice.id) ?? null)),
				note: order.contract_remarks ?? null,
				duty: null,
				import_vat: null
			};
		});
	});
}

/** The categories of some products, by id. */
const readCategories = <E>(reader: ReportReader<E>, products: Iterable<Id<'products'>>) =>
	readNamed(products, (batch, page) =>
		Effect.map(
			reader.query({
				products: { where: { id: { in: batch } }, fields: ['category'], limit: 500, ...page }
			}),
			(answer) => answer.products
		)
	).pipe(
		Effect.map(
			(rows): ReadonlyMap<string, string | null> =>
				new Map(rows.map(({ id, category }) => [id, category]))
		)
	);

/**
 * The lines of the orders written in `range` and linked to Kingdee, but for those of a `covered` ledger, whose own list
 * is read instead.
 */
export const readOrderLines = <E>(
	reader: ReportReader<E>,
	direction: TradeDirection,
	range: TradeDays,
	covered: readonly Id<'sys_integration'>[] = []
) =>
	Effect.gen(function* () {
		const request = ordersRead(direction, range, covered).orders;
		const orders = yield* readAllPages((after) =>
			Effect.map(
				reader.query({ orders: { ...request, ...(after ? { after } : {}) } }),
				(page) => page.orders
			)
		);
		const invoices = orders.flatMap(({ transactions }) =>
			transactions.flatMap(({ id, kind, status }) =>
				kind === 'invoice' && status === 'issued' ? [id] : []
			)
		);
		const [categories, payments] = yield* Effect.all(
			[
				readCategories(
					reader,
					orders.flatMap(({ lines }) => lines.map(({ product }) => product))
				),
				readNamed(invoices, (batch, page) =>
					Effect.map(
						reader.query({
							source_payments: {
								where: { invoice: { in: batch }, active: { eq: true } },
								fields: ['invoice', 'amount', 'settled_on'],
								limit: 1000,
								...page
							}
						}),
						(answer) => answer.source_payments
					)
				)
			],
			{ concurrency: 2 }
		);
		return orderLines(orders, categories, payments);
	});

/** The orders held here of some Kingdee orders, by `<ledger>:<Kingdee id>`. */
export const readOrdersOfKingdee = <E>(
	reader: ReportReader<E>,
	direction: TradeDirection,
	keys: readonly { readonly ledger: Id<'sys_integration'>; readonly fid: string }[]
) => {
	const ledgers = [...new Set(keys.map(({ ledger }) => ledger))];
	return readNamed(
		keys.map(({ fid }) => fid),
		(batch, page) =>
			Effect.map(
				reader.query({
					orders: {
						where: {
							direction: { eq: direction },
							ledger: { in: ledgers },
							kingdee_fid: { in: batch }
						},
						fields: ['ledger', 'kingdee_fid', 'owner_name'],
						lines: { fields: ['source_entry_id', 'product', 'net', 'tax'] },
						limit: 500,
						...page
					}
				}),
				(answer) => answer.orders
			)
	).pipe(
		Effect.map(
			(orders) => new Map(orders.map((order) => [`${order.ledger}:${order.kingdee_fid}`, order]))
		)
	);
};
