// Pure zero-runtime-dep trade report filters, aggregations, order/purchase line builders, and key chunking service.
import {
	DECIMAL_ZERO,
	PlainDate,
	absDecimal,
	addDecimal,
	cmpDecimal,
	divDecimal,
	formatDecimalFixed,
	mulDecimal,
	parseDecimalUnsafe,
	subDecimal,
	type Id,
	type ScaledDecimal
} from '@norbital-ai/fuselage/pure';
import type { QueryRow, Row } from '@norbital-ai/fuselage';
import { historyFrom, type Period } from '../period/+service.js';
import { purchasePaymentStatus, type TradeLine } from '../purchase_listing/+service.js';
import { currencyDigits, displayUnit, qtyToDisplay } from '../quantities/+service.js';

const HUNDRED: ScaledDecimal = { value: 100n, scale: 0 };
const compareAscii = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const dec = (value: string | null | undefined): ScaledDecimal =>
	value ? parseDecimalUnsafe(value) : DECIMAL_ZERO;
const sumDecs = (values: Iterable<ScaledDecimal>): ScaledDecimal => {
	let total: ScaledDecimal = DECIMAL_ZERO;
	for (const v of values) total = addDecimal(total, v);
	return total;
};

/** Splits an iterable of keys into deduplicated batches of at most `size` elements. */
export function chunkKeys<T>(items: Iterable<T>, size = 500): readonly (readonly T[])[] {
	const unique = [...new Set(items)];
	const out: T[][] = [];
	const step = Math.max(1, size);
	for (let i = 0; i < unique.length; i += step) out.push(unique.slice(i, i + step));
	return out;
}

export type TradeDirection = Row<'orders'>['direction'];

/** What is counted: what was ordered, what was delivered or received, or what was invoiced. */
export const tradeBases = ['order', 'delivery', 'invoice'] as const;
export type TradeBasis = (typeof tradeBases)[number];
export type TradeRange = { readonly from: PlainDate; readonly to: PlainDate };
/** The days counted, both ends with them, or every day. */
export type TradeDays = TradeRange | { readonly from: null; readonly to: null };
export type TradeScope = TradeDays & {
	readonly direction: TradeDirection;
	readonly basis: TradeBasis;
	/** Only the related parties, or all but them; `null` is everyone. */
	readonly parties: 'related' | 'third' | null;
};

/** The ways a report is counted, and the lines behind it. */
export const tradeViews = ['party', 'model', 'staff', 'date', 'lines'] as const;
export type TradeBy = Exclude<(typeof tradeViews)[number], 'lines'>;

const relatedPartyWhere = { party: { is: { related_party: { eq: true } } } };
const partiesWhere = ({ parties }: TradeScope) =>
	parties === null ? {} : parties === 'related' ? relatedPartyWhere : { not: relatedPartyWhere };

/** The orders of a period: those Kingdee holds and has not voided. */
export const ordersWhere = (scope: TradeScope) => ({
	direction: { eq: scope.direction },
	linked: { eq: true },
	voided: { eq: false },
	...(scope.from === null ? {} : { ordered_on: { gte: scope.from, lte: scope.to } }),
	...partiesWhere(scope)
});

/** The delivery or invoice lines of a period. */
export const linesWhere = (scope: TradeScope) => ({
	direction: { eq: scope.direction },
	kind: { eq: scope.basis === 'invoice' ? ('invoice' as const) : ('delivery' as const) },
	...(scope.from === null ? {} : { dated_on: { gte: scope.from, lte: scope.to } }),
	...partiesWhere(scope)
});

type Currency = Row<'orders'>['currency'];

/** One row of a report: a party, a model, a person or a date, in one currency and unit. */
export type TradeGroup = {
	readonly key: string;
	readonly name: string;
	/** The party or the product the row is of, where it is of one. */
	readonly party: Id<'parties'> | null;
	readonly product: Id<'products'> | null;
	readonly currency: Currency;
	/** `null` where the goods are in no one unit. */
	readonly unit: string | null;
	readonly quantity: string | null;
	readonly net: string | null;
	/** How many orders; `null` where they are not counted. */
	readonly orders: number | null;
	readonly cost: string | null;
	readonly cost_currency: Currency | null;
	readonly margin: string | null;
};

export type TradeGroupSums = {
	readonly quantity?: string | null;
	readonly net?: string | null;
	readonly cost?: string | null;
	readonly margin?: string | null;
};

export const makeTradeGroup = (
	key: string | null | undefined,
	name: string | null | undefined,
	of: {
		readonly currency: Currency;
		readonly unit: string | null;
		readonly cost_currency?: Currency | null;
		readonly party?: Id<'parties'> | null;
		readonly product?: Id<'products'> | null;
	},
	sum: TradeGroupSums | undefined,
	orders: number | null = null
): TradeGroup => ({
	key: key ?? '',
	name: name ?? '',
	party: of.party ?? null,
	product: of.product ?? null,
	currency: of.currency,
	unit: of.unit,
	quantity: sum?.quantity ?? null,
	net: sum?.net ?? null,
	orders,
	cost: sum?.cost ?? null,
	cost_currency: of.cost_currency ?? null,
	margin: sum?.margin ?? null
});

/** Builds an order-count lookup keyed by `(groupKey, currency)` from aggregate rows. */
export const orderCountLookup = <K extends { readonly currency: string }>(
	rows: readonly { readonly key: K; readonly count: number }[],
	of: (key: K) => string | null
) => {
	const counts = new Map(rows.map(({ key, count }) => [`${of(key)}:${key.currency}`, count]));
	return (key: string | null | undefined, currency: string) =>
		counts.get(`${key ?? null}:${currency}`) ?? null;
};

/** Maps unpaid `account_entries` aggregate rows into a per-order-currency unpaid summary map. */
export const mapUnpaidEntries = (
	rows: readonly {
		readonly key: { readonly currency: string; readonly 'order.currency': string | null };
		readonly sum: { readonly remaining?: string | null };
	}[]
): ReadonlyMap<string, { readonly currency: string; readonly amount: string }> =>
	new Map(
		rows.flatMap(({ key: { currency, 'order.currency': orderCurrency }, sum }) =>
			orderCurrency
				? [
						[
							orderCurrency,
							{
								currency,
								amount: formatDecimalFixed(dec(sum.remaining), currencyDigits(currency))
							}
						] as const
					]
				: []
		)
	);

const moneyFields = ['quantity', 'net', 'cost', 'margin'] as const;

const percent = (part: ScaledDecimal, whole: ScaledDecimal): string | null => {
	if (cmpDecimal(whole, DECIMAL_ZERO) <= 0) return null;
	const quotient = divDecimal(mulDecimal(part, HUNDRED), whole, 1, 'half-from-zero');
	return quotient === undefined ? null : formatDecimalFixed(quotient, 1);
};

const added = (
	rows: readonly TradeGroup[],
	field: (typeof moneyFields)[number],
	digits: number
): string | null =>
	rows.some((row) => row[field] !== null)
		? formatDecimalFixed(sumDecs(rows.map((row) => dec(row[field]))), digits)
		: null;

const sumOf = (rows: readonly TradeGroup[], currency: string) => {
	const cost_currency = rows.find((row) => row.cost_currency !== null)?.cost_currency ?? null;
	const digits = cost_currency === null ? 2 : currencyDigits(cost_currency);
	const cost = added(rows, 'cost', digits);
	const margin = added(rows, 'margin', digits);
	return {
		net: added(rows, 'net', currencyDigits(currency)),
		orders: rows.some((row) => row.orders !== null)
			? rows.reduce((sum, row) => sum + (row.orders ?? 0), 0)
			: null,
		cost_currency,
		cost,
		margin,
		margin_rate: margin === null ? null : percent(dec(margin), addDecimal(dec(cost), dec(margin)))
	};
};

const inUnits = (rows: readonly TradeGroup[], locale: string) => {
	const byUnit = new Map<string, TradeGroup[]>();
	for (const row of rows) {
		const u = row.unit ?? '';
		const list = byUnit.get(u);
		if (list) list.push(row);
		else byUnit.set(u, [row]);
	}
	return [...byUnit].map(([unit, held]) => ({
		unit: displayUnit(unit, locale) || unit,
		quantity: qtyToDisplay(added(held, 'quantity', 3), unit)
	}));
};

/** What a period comes to, a currency at a time, the largest first: amounts are never added across currencies. */
export const tradeTotals = (days: readonly TradeGroup[], locale: string) => {
	const byCurrency = new Map<Currency, TradeGroup[]>();
	for (const row of days) {
		const list = byCurrency.get(row.currency);
		if (list) list.push(row);
		else byCurrency.set(row.currency, [row]);
	}
	return [...byCurrency]
		.map(([currency, rows]) => {
			const seenKeys = new Map<string, TradeGroup>();
			for (const row of rows) if (!seenKeys.has(row.key)) seenKeys.set(row.key, row);
			const orders = [...seenKeys.values()];
			return {
				currency,
				...sumOf(rows, currency),
				orders: orders.some((row) => row.orders != null)
					? orders.reduce((sum, row) => sum + (row.orders ?? 0), 0)
					: null,
				quantity: inUnits(rows, locale)
			};
		})
		.toSorted((a, b) => cmpDecimal(dec(b.net), dec(a.net)) || compareAscii(a.currency, b.currency));
};

/** Over a year or every day, the dates go by month. */
export const byMonth = (step: Period['step']) => step === 'year' || step === 'all';

/** The rows as a page shows them: dates by month where they go so, in the unit people read, with each one's share. */
export const shownGroups = (
	rows: readonly TradeGroup[],
	by: TradeBy,
	step: Period['step'],
	locale: string
) => {
	const byCurrency = new Map<string, TradeGroup[]>();
	for (const row of rows) {
		const list = byCurrency.get(row.currency);
		if (list) list.push(row);
		else byCurrency.set(row.currency, [row]);
	}
	const whole = new Map(
		[...byCurrency].map(([currency, held]) => [currency, sumDecs(held.map(({ net }) => dec(net)))])
	);
	const named = rows.map((row) =>
		by === 'date' && byMonth(step)
			? { ...row, key: `${row.key.slice(0, 7)}-01`, name: `${row.key.slice(0, 7)}-01` }
			: row
	);
	const grouped = new Map<string, TradeGroup[]>();
	for (const row of named) {
		const id = JSON.stringify([row.key, row.currency, row.unit]);
		const list = grouped.get(id);
		if (list) list.push(row);
		else grouped.set(id, [row]);
	}
	return [...grouped]
		.flatMap(([$id, held]) => {
			const [first] = held;
			if (!first) return [];
			const { key, name, currency, party, product } = first;
			const sums = sumOf(held, currency);
			const [goods] = inUnits(held, locale);
			return [
				{
					$id,
					key,
					name,
					party,
					product,
					currency,
					unit: goods?.unit ?? '',
					quantity: goods?.quantity ?? null,
					...sums,
					share: percent(dec(sums.net), whole.get(currency) ?? DECIMAL_ZERO)
				}
			];
		})
		.sort((a, b) =>
			by === 'date'
				? compareAscii(a.key, b.key) || compareAscii(a.currency, b.currency)
				: cmpDecimal(dec(b.net), dec(a.net)) || compareAscii(a.name, b.name)
		);
};
export type ShownGroup = ReturnType<typeof shownGroups>[number];

// ── Order & purchase line builders (former `reports/orders.ts` & `reports/purchases.ts`) ──

/** The last of some days; `null` where there is none. */
export const latest = (days: readonly (PlainDate | null)[]): PlainDate | null =>
	days.reduce<PlainDate | null>((last, day) => (day && (!last || day > last) ? day : last), null);

const termsOf = (name: string | null | undefined) => (name && name !== '*' ? name : null);

/** Query spec for orders included in the listing report. */
export const ordersReportRead = (
	direction: TradeDirection,
	days: TradeDays,
	covered: readonly Id<'sys_integration'>[]
) =>
	({
		name: 'report',
		as_of: 'approved',
		where: {
			direction: { eq: direction },
			linked: { eq: true },
			voided: { eq: false },
			...(days.from === null ? {} : { ordered_on: { gte: days.from, lte: days.to } }),
			...(covered.length
				? {
						or: [
							{ not: { ledger: { in: covered } } },
							{ ordered_on: { lt: PlainDate.unsafe(historyFrom) } }
						]
					}
				: {})
		},
		order_by: [{ ordered_on: 'desc' }, { number: 'asc' }],
		limit: 500
	}) as const;

type ReportOrderRow = QueryRow<'orders', 'report'>;
type ReportPayment = Pick<Row<'source_payments'>, 'invoice' | 'amount' | 'settled_on'>;

const shareOut = (
	amount: ScaledDecimal,
	weights: readonly ScaledDecimal[],
	digits: number
): readonly ScaledDecimal[] => {
	const whole = sumDecs(weights);
	let left = amount;
	return weights.map((weight, index) => {
		const share =
			index === weights.length - 1
				? left
				: cmpDecimal(whole, DECIMAL_ZERO) === 0
					? DECIMAL_ZERO
					: (divDecimal(mulDecimal(amount, weight), whole, digits, 'half-from-zero') ??
						DECIMAL_ZERO);
		left = subDecimal(left, share);
		return share;
	});
};

type Billed = {
	readonly invoice: ReportOrderRow['transactions'][number];
	readonly quantity: ScaledDecimal;
	readonly billed: ScaledDecimal;
	readonly paid: ScaledDecimal;
	readonly status: 0 | 1 | 2 | null;
};

function billedByLine(order: ReportOrderRow, paid: ReadonlyMap<string, ScaledDecimal>) {
	const byLine = new Map<string, Billed[]>();
	const lines = new Map(order.lines.map((line) => [String(line.id), line]));
	const digits = currencyDigits(order.currency);
	for (const invoice of order.transactions) {
		if (invoice.status !== 'issued' || invoice.kind !== 'invoice') continue;
		const items = (invoice.items ?? []).filter((item) => lines.has(item.order_line_id));
		if (items.length === 0) continue;
		const total = dec(invoice.total);
		const settled = paid.get(invoice.id) ?? DECIMAL_ZERO;
		const known = items.every((item) => item.net_amount != null);
		const weights = items.map((item) => {
			const line = lines.get(item.order_line_id);
			const ordered = dec(line?.quantity);
			return known
				? dec(item.net_amount)
				: cmpDecimal(ordered, DECIMAL_ZERO) === 0
					? DECIMAL_ZERO
					: (divDecimal(
							mulDecimal(dec(line?.net), dec(item.quantity)),
							ordered,
							12,
							'half-from-zero'
						) ?? DECIMAL_ZERO);
		});
		const billed = shareOut(total, weights, digits);
		const paidShares = shareOut(settled, weights, digits);
		const status: 0 | 1 | 2 | null =
			cmpDecimal(total, DECIMAL_ZERO) === 0
				? null
				: cmpDecimal(settled, DECIMAL_ZERO) === 0
					? 0
					: cmpDecimal(absDecimal(settled), absDecimal(total)) < 0
						? 1
						: 2;
		for (const [index, item] of items.entries()) {
			const held = byLine.get(item.order_line_id) ?? [];
			held.push({
				invoice,
				quantity: dec(item.quantity),
				billed: billed[index] ?? DECIMAL_ZERO,
				paid: paidShares[index] ?? DECIMAL_ZERO,
				status
			});
			byLine.set(item.order_line_id, held);
		}
	}
	return byLine;
}

/** Expands approved report orders, product categories, and invoice payments into normalized `TradeLine` rows. */
export function orderLines(
	orders: readonly ReportOrderRow[],
	categories: ReadonlyMap<string, string | null>,
	payments: readonly ReportPayment[]
): TradeLine[] {
	const paid = new Map<string, ScaledDecimal>();
	const paidOn = new Map<string, PlainDate | null>();
	for (const { invoice, amount, settled_on } of payments) {
		if (!invoice) continue;
		paid.set(invoice, addDecimal(paid.get(invoice) ?? DECIMAL_ZERO, dec(amount)));
		paidOn.set(invoice, latest([paidOn.get(invoice) ?? null, settled_on]));
	}
	return orders.flatMap((order) => {
		const digits = currencyDigits(order.currency);
		const bills = billedByLine(order, paid);
		const moved = new Map<string, { quantity: ScaledDecimal; on: PlainDate | null }>();
		for (const { kind, status, issued_on, items } of order.transactions)
			if (kind === 'delivery' && status === 'issued')
				for (const item of items ?? []) {
					const held = moved.get(item.order_line_id);
					moved.set(item.order_line_id, {
						quantity: addDecimal(held?.quantity ?? DECIMAL_ZERO, dec(item.quantity)),
						on: latest([held?.on ?? null, issued_on])
					});
				}
		return order.lines.map((line): TradeLine => {
			const held = moved.get(line.id);
			const movedQty = line.shipped_quantity
				? dec(line.shipped_quantity)
				: (held?.quantity ?? DECIMAL_ZERO);
			const billed = bills.get(line.id) ?? [];
			const statuses = billed.flatMap(({ status }) => (status === null ? [] : [status]));
			const invoiced = sumDecs(billed.map((one) => one.billed));
			const settled = sumDecs(billed.map((one) => one.paid));
			const money = (value: ScaledDecimal) =>
				billed.length ? formatDecimalFixed(value, digits) : null;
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
				moved_qty: formatDecimalFixed(movedQty, 3),
				unmoved_qty: formatDecimalFixed(subDecimal(dec(line.quantity), movedQty), 3),
				moved_on: held?.on ?? null,
				invoice_numbers: [...new Set(billed.map(({ invoice }) => invoice.reference))].join(', '),
				invoiced_on: latest(billed.map(({ invoice }) => invoice.issued_on)),
				billed_currency: order.currency,
				invoiced: money(invoiced),
				paid: money(settled),
				unpaid: money(subDecimal(invoiced, settled)),
				terms: termsOf(order.payment_terms?.name),
				due_on: latest(billed.map(({ invoice }) => invoice.due_on)),
				payment: purchasePaymentStatus(
					billed.length,
					statuses.length ? Math.min(...statuses) : null,
					statuses.length ? Math.max(...statuses) : null,
					formatDecimalFixed(sumDecs(billed.map(({ quantity }) => quantity)), 3),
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

type PurchasePeriodRow = QueryRow<'source_purchase_orders', 'row'>;
type KingdeeOrderLineRef = QueryRow<'orders', 'kingdee_lines'>;

/** Customs duty and import VAT a ledger holds that no order of the list carries. */
export type BorderNotice = {
	readonly currency: string;
	readonly unattached_rows: number;
	readonly unattached_amount: string;
	readonly before_start_rows: number;
	readonly before_start_amount: string;
};

const importVatOf = (
	vat: string,
	invoiced: string | null,
	net: string | null,
	digits: number
): string | null => {
	const invoices =
		invoiced === null || net === null ? DECIMAL_ZERO : subDecimal(dec(invoiced), dec(net));
	const atBorder = subDecimal(dec(vat), invoices);
	return cmpDecimal(atBorder, DECIMAL_ZERO) === 0 ? null : formatDecimalFixed(atBorder, digits);
};

/** Maps Kingdee `source_purchase_orders` period rows into normalized `TradeLine` entries with border duty & import VAT. */
export function purchaseEntryLines(
	periods: readonly PurchasePeriodRow[],
	{ from, to }: TradeDays,
	related: ReadonlySet<string>,
	held: ReadonlyMap<string, KingdeeOrderLineRef>
): readonly TradeLine[] {
	return periods.flatMap((period) => {
		const digits = currencyDigits(period.currency);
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
					net: line?.net ?? null,
					tax: line?.tax ?? null,
					total: entry.amount ?? null,
					moved_qty: entry.received_qty,
					unmoved_qty: formatDecimalFixed(
						subDecimal(dec(entry.quantity), dec(entry.received_qty)),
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
							: formatDecimalFixed(subDecimal(dec(invoice_amount), dec(paid_amount)), digits),
					terms: entry.settlement ?? null,
					due_on: entry.due_on ?? null,
					payment: entry.payment_status ?? null,
					paid_on: entry.paid_on ?? null,
					note: entry.note ?? null,
					duty: entry.duty ?? null,
					import_vat:
						vat_amount == null
							? null
							: importVatOf(vat_amount, invoice_amount ?? null, net_amount ?? null, digits)
				}
			];
		});
	});
}

/** Extracts unattached/before-start customs expense notices from `source_purchase_orders` headers. */
export const borderNotices = (
	heads: readonly Pick<PurchasePeriodRow, 'currency' | 'expense_notice'>[]
): readonly BorderNotice[] =>
	heads.flatMap(({ currency, expense_notice }): BorderNotice[] =>
		expense_notice ? [{ currency, ...expense_notice }] : []
	);

/** Merges ledger purchase lines and workspace order lines in newest-date, ascending-order-number order. */
export const mergePurchaseLines = (
	entries: readonly TradeLine[],
	own: readonly TradeLine[]
): readonly TradeLine[] =>
	[...entries, ...own].toSorted(
		(x, y) =>
			compareAscii(y.ordered_on, x.ordered_on) || compareAscii(x.order_number, y.order_number)
	);

const SALES_POLICIES = new Set([
	'sales',
	'sales_all_orders',
	'procurement_all_orders',
	'manager',
	'finance'
]);

export type TradeCatalogAccess = {
	readonly isAdmin: boolean;
	readonly policies: readonly string[];
	readonly hasPurchaseOrders: boolean;
	readonly hasFullPricedOrders: boolean;
	readonly hasTradeLines: boolean;
};

/** Whoever only buys: they see no sales, nor what customers owe. */
export const isBuyerOnly = (
	access: Pick<TradeCatalogAccess, 'isAdmin' | 'policies' | 'hasPurchaseOrders'>
): boolean =>
	access.hasPurchaseOrders &&
	!access.isAdmin &&
	!access.policies.some((policy) => SALES_POLICIES.has(policy));

/** The dates the reader's lines can be counted by: orders with their prices, and the documents their policies read. */
export const availableTradeBases = (
	access: TradeCatalogAccess,
	direction: TradeDirection
): readonly TradeBasis[] => {
	if (direction === 'sales' && isBuyerOnly(access)) return [];
	const ordered = direction === 'sales' ? access.hasFullPricedOrders : access.hasPurchaseOrders;
	return tradeBases.filter((basis) => (basis === 'order' ? ordered : access.hasTradeLines));
};
