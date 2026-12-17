import { cashPortion, type CashShare } from './commission-cash.js';
import { BigDecimal, DateTime, Duration, Effect, Option, Schema, Stream } from 'effect';
import {
	commissionContext,
	evaluateCommission,
	DEFAULT_COMMISSION_EXPRESSION,
	COMMISSION_ENGINE
} from './commission-expressions.js';
import {
	PlainDate,
	type Cursor,
	type Id,
	type Page,
	type ReadAnswer,
	type ReadRequest,
	type ReadRequestBase,
	type Row
} from '@norbital-ai/fuselage';
import { floorFor, floorNetInUnit, hash, unitRatio } from './commercial.js';
import { commercialSalesFields, salesOrigin } from './sales-fact-fields.js';
import { earliestReceivablesCutoff } from './receivables.js';
import { earliestPayablesCutoff } from './payables.js';
import {
	currencyDigits,
	fixedDecimal,
	purchasePaymentStatus,
	type PurchasePaymentStatus
} from './purchase-listing.js';
/** The order fields the commission and report helpers read. */
export const reportFields = [
	'number',
	'direction',
	'linked',
	'owner',
	'warehouse',
	'currency',
	'ordered_on',
	'freight_treatment',
	'commission'
] as const;
const reportLineFields = [
	'product',
	'product_code',
	'product_name',
	'unit',
	'quantity',
	'net',
	'floor_net'
] as const;
/** The order layers the commission and sales helpers read: its party's code and its lines. */
export const reportLayers = {
	party: { fields: ['external_code'] },
	lines: { fields: reportLineFields }
} as const;
export type ReportOrder = Pick<Row<'orders'>, 'id' | (typeof reportFields)[number]> &
	Partial<Pick<Row<'orders'>, 'kingdee'>> & {
		readonly party: Pick<Row<'parties'>, 'external_code'> | null;
		readonly lines: readonly Pick<Row<'order_lines'>, 'id' | (typeof reportLineFields)[number]>[];
	};
export const commissionFloorFields = [
	'product',
	'group_code',
	'currency',
	'effective_on',
	'unit',
	'floor_net'
] as const;
export type CommissionFloor = Pick<Row<'pricing_floors'>, (typeof commissionFloorFields)[number]>;
export type CommissionFloorBook = {
	readonly planStarts?: ReadonlyMap<string, string>;
	readonly floors: readonly CommissionFloor[];
	readonly warehouses: readonly Pick<Row<'warehouses'>, 'id' | 'group_code'>[];
};
export type CommissionFact = Pick<
	Row<'source_sales_lines'>,
	| 'id'
	| 'order'
	| 'order_line'
	| 'kind'
	| 'reference'
	| 'unit'
	| 'quantity'
	| 'currency'
	| 'net_amount'
	| 'active'
	| 'business_on'
> & { readonly cash?: CashShare };
export const commissionFactFields = [
	'freight',
	'external_code',
	'tax_amount',
	'order',
	'order_line',
	'kind',
	'reference',
	'unit',
	'quantity',
	'currency',
	'net_amount',
	'active',
	'business_on'
] as const;
const sameUnit = (a: string, b: string) => {
	if (a === b) return true;
	if (a.normalize('NFKC').trim().toLowerCase() === b.normalize('NFKC').trim().toLowerCase())
		return true;
	const ratio = unitRatio(a, b);
	return ratio !== null && BigDecimal.equals(ratio, BigDecimal.fromBigInt(1n));
};
const formatExact = (value: BigDecimal.BigDecimal, scale = Math.max(0, value.scale)) =>
	fixedDecimal(value, scale);
/** Commission per line of a confirmed sales order: its quoted lines, or the `actual` source facts against them. */
function commissionLines(
	order: ReportOrder,
	actual?: readonly CommissionFact[],
	book?: CommissionFloorBook,
	mode: 'statement' | 'estimate' = 'statement'
) {
	if (order.direction !== 'sales' || (mode === 'statement' && !order.linked)) return [];
	const rule = order.commission;
	const entries = actual
		? actual.map((fact) => ({
				line: order.lines.find((line) => line.id === fact.order_line),
				fact
			}))
		: order.lines.map((line) => ({ line, fact: undefined }));
	return entries.map(({ line, fact }) => {
		const orderLine = line?.id ?? fact?.order_line;
		const rawQuantity = fact?.quantity ?? line?.quantity;
		if (orderLine === undefined || orderLine === null || rawQuantity === undefined)
			throw new Error('No commission source line');
		const base = {
			order_line: orderLine,
			product: line?.product_name ?? '',
			quantity: rawQuantity,
			basis_unit: rule?.basis_unit ?? '',
			spread: null,
			amount: null
		};
		// Routing a fallback order never establishes the beneficiary of a commission.
		if (order.kingdee && order.kingdee.owner_verified !== true)
			return { ...base, reason: 'owner_unverified' as const };
		if (
			!line ||
			(fact &&
				(fact.net_amount === null ||
					!sameUnit(fact.unit, line.unit) ||
					fact.currency !== order.currency))
		)
			return { ...base, reason: 'expression_error' as const };
		if (!rule) return { ...base, reason: 'rule_missing' as const };
		const quantity = fact
			? BigDecimal.format(BigDecimal.abs(BigDecimal.fromStringUnsafe(fact.quantity)))
			: line.quantity;
		const factNet = fact?.net_amount;
		if (fact && factNet == null) return { ...base, reason: 'expression_error' as const };
		const net =
			factNet == null
				? line.net
				: BigDecimal.format(BigDecimal.abs(BigDecimal.fromStringUnsafe(factNet)));
		const groupCode = book
			? book.warehouses.find((w) => w.id === order.warehouse)?.group_code
			: undefined;
		const resolvedFloor = book ? floorFor(order, groupCode, line, book.floors) : undefined;
		const floorNet = book
			? resolvedFloor
				? floorNetInUnit(resolvedFloor, line.unit)
				: null
			: line.floor_net;
		if (rule.engine_version && rule.engine_version !== COMMISSION_ENGINE)
			return { ...base, reason: 'expression_error' as const };
		const parameters = rule.parameters ?? [];
		if (
			[quantity, net, rule.fixed_rate, rule.spread_pct, ...parameters.map((p) => p.value)].some(
				(value) => Option.isNone(BigDecimal.fromString(value))
			) ||
			(floorNet !== null && Option.isNone(BigDecimal.fromString(floorNet)))
		)
			return { ...base, reason: 'expression_error' as const };
		const ratio = rule.basis_unit ? unitRatio(line.unit, rule.basis_unit) : null;
		const factor = ratio && BigDecimal.isPositive(ratio) ? BigDecimal.format(ratio) : null;
		const context = commissionContext({
			quantity,
			net,
			floor_net: floorNet,
			factor,
			product_code: line.product_code,
			product_name: line.product_name,
			unit: line.unit,
			currency: order.currency,
			ordered_on: order.ordered_on,
			party_code: order.party?.external_code ?? '',
			fixed_rate: rule.fixed_rate,
			spread_pct: rule.spread_pct,
			parameters
		});
		const evaluated = evaluateCommission(
			rule.eligibility_expression ?? 'true',
			rule.amount_expression ?? DEFAULT_COMMISSION_EXPRESSION,
			context
		);
		if (!evaluated.ok) {
			const isDefaultExpr =
				!rule.amount_expression || rule.amount_expression === DEFAULT_COMMISSION_EXPRESSION;
			const reason =
				evaluated.phase === 'amount_eval' && isDefaultExpr
					? !floorNet
						? ('floor_missing' as const)
						: !factor
							? ('unit_mismatch' as const)
							: ('expression_error' as const)
					: ('expression_error' as const);
			return { ...base, reason };
		}
		const qtyBd = BigDecimal.fromStringUnsafe(quantity);
		const spread =
			floorNet && factor && BigDecimal.isPositive(qtyBd)
				? BigDecimal.scale(
						BigDecimal.round(
							BigDecimal.divideUnsafe(
								BigDecimal.subtract(
									BigDecimal.scale(
										BigDecimal.round(
											BigDecimal.divideUnsafe(BigDecimal.fromStringUnsafe(net), qtyBd),
											{ scale: 18 }
										),
										18
									),
									BigDecimal.fromStringUnsafe(floorNet)
								),
								BigDecimal.fromStringUnsafe(factor)
							),
							{ scale: 8 }
						),
						8
					)
				: null;
		const negative =
			fact?.kind === 'return' ||
			(fact !== undefined &&
				(BigDecimal.isNegative(BigDecimal.fromStringUnsafe(fact.quantity)) ||
					(fact.net_amount !== null &&
						BigDecimal.isNegative(BigDecimal.fromStringUnsafe(fact.net_amount)))));
		const digits = currencyDigits(order.currency);
		const full = BigDecimal.scale(
			BigDecimal.round(negative ? BigDecimal.negate(evaluated.amount) : evaluated.amount, {
				scale: digits,
				mode: 'half-from-zero'
			}),
			digits
		);
		return {
			...base,
			spread,
			amount: fact?.cash ? cashPortion(full, fact.cash, digits) : full,
			reason: evaluated.eligible ? ('resolved' as const) : ('ineligible' as const)
		};
	});
}
/** This path cannot produce a statement hash. Missing inputs are shown rather than summed as zero. */
export function orderEstimate(order: ReportOrder, book: CommissionFloorBook) {
	const lines = commissionLines(order, undefined, book, 'estimate');
	const issue = lines.find((l) => l.amount === null);
	return {
		id: order.id,
		number: order.number,
		ordered_on: order.ordered_on,
		currency: order.currency,
		amount:
			issue || !lines.length
				? null
				: fixedDecimal(
						BigDecimal.sumAll(lines.flatMap((l) => l.amount ?? [])),
						currencyDigits(order.currency)
					),
		issue: issue?.reason ?? null
	};
}
export const commissionCalculation = (
	order: ReportOrder,
	actual?: readonly CommissionFact[],
	book?: CommissionFloorBook
) =>
	Effect.sync(() => {
		const lines = commissionLines(order, actual, book);
		const unresolved_lines = lines.filter((line) => line.amount === null).length;
		const amount = unresolved_lines
			? null
			: BigDecimal.scale(
					BigDecimal.round(
						BigDecimal.sumAll(lines.flatMap((line) => (line.amount === null ? [] : [line.amount]))),
						{ scale: currencyDigits(order.currency) }
					),
					currencyDigits(order.currency)
				);
		const snapshot = {
			eligible: order.linked,
			lines: lines.map((line) => ({
				order_line: line.order_line,
				product: line.product,
				quantity: line.quantity,
				basis_unit: line.basis_unit,
				spread: line.spread && formatExact(line.spread, 8),
				amount: line.amount && formatExact(line.amount),
				reason: line.reason
			}))
		};
		return {
			calculation_hash: hash({
				snapshot,
				rule: order.commission,
				...(actual ? { actual } : {})
			}),
			amount,
			unresolved_lines,
			snapshot
		};
	});
/**
 * The sales read: active source sales lines, each with its confirmed sales order (party name and lines), product and
 * salesperson names.
 */
export const salesRead = {
	source_sales_lines: {
		where: { active: { eq: true }, kind: { ne: 'invoice' } },
		fields: [...commercialSalesFields, 'booked_cost', 'booked_cost_currency'],
		order: {
			where: { direction: { eq: 'sales' }, linked: { eq: true } },
			fields: [
				'number',
				'party',
				'owner',
				'currency',
				'freight_treatment',
				'ordered_on',
				'kingdee'
			],
			party: { fields: ['name', 'region', 'related_party'] },
			lines: { fields: ['product', 'product_code', 'product_name', 'floor_net'] }
		}
	},
	products: { fields: ['name', 'category'] },
	parties: { fields: ['source', 'external_code', 'region', 'related_party'] },
	sys_user: { output: 'directory', fields: ['name'] }
} as const;
export const commercialSalesRead = {
	...salesRead,
	source_sales_lines: {
		...salesRead.source_sales_lines,
		output: 'commercial',
		fields: commercialSalesFields
	}
} as const;
type FullSalesAnswer = ReadAnswer<typeof salesRead>;
type FullSalesFact = FullSalesAnswer['source_sales_lines']['rows'][number];
type CostFields = 'booked_cost' | 'booked_cost_currency';
type ReportFact = Omit<FullSalesFact, CostFields> & Partial<Pick<FullSalesFact, CostFields>>;
type SalesPartyLookup = Pick<
	Row<'parties'>,
	'source' | 'external_code' | 'region' | 'related_party'
>;
type SalesAnswer = Omit<FullSalesAnswer, 'source_sales_lines' | 'products' | 'parties'> & {
	products?: FullSalesAnswer['products'];
	parties?: { readonly rows: readonly SalesPartyLookup[] };
	source_sales_lines: { readonly rows: readonly ReportFact[] };
};
export type SalesBasis = 'invoice' | 'delivery';
type SalesRange = {
	readonly from?: string | null;
	readonly to?: string | null;
	readonly basis?: SalesBasis;
};
const kindsOnBasis = {
	invoice: ['invoice', 'invoice_only'],
	delivery: ['shipment', 'return']
} as const satisfies Record<SalesBasis, readonly Row<'source_sales_lines'>['kind'][]>;
const salesFactsReadDuring = (
	range: { from: PlainDate | null; to: PlainDate | null; basis: SalesBasis },
	commercial = false,
	limit = 500
) => {
	const where = {
		active: { eq: true },
		kind: { in: kindsOnBasis[range.basis] },
		...(range.from || range.to
			? {
					business_on: {
						...(range.from ? { gte: range.from } : {}),
						...(range.to ? { lte: range.to } : {})
					}
				}
			: {})
	};
	const read = commercial ? commercialSalesRead : salesRead;
	return {
		source_sales_lines: {
			...read.source_sales_lines,
			where,
			limit,
			order_by: [{ business_on: 'desc' }, { reference: 'asc' }] as const
		}
	};
};
export class ReportRowsChanged extends Schema.TaggedError<ReportRowsChanged>()(
	'ReportRowsChanged',
	{}
) {}

const collectReportPages = <A extends { readonly id: string }, E>(
	first: Page<A> & { readonly total: number },
	read: (after: Cursor) => Effect.Effect<Page<A>, E>
) =>
	Stream.paginate<Cursor | null, A, E>(null, (after) =>
		Effect.map(
			after === null ? Effect.succeed(first) : read(after),
			(page) => [page.rows, Option.fromNullOr(page.next)] as const
		)
	).pipe(
		Stream.runCollect,
		Effect.flatMap((rows) =>
			rows.length === first.total && new Set(rows.map((row) => row.id)).size === rows.length
				? Effect.succeed(rows)
				: Effect.fail(new ReportRowsChanged())
		)
	);

export const reportPages = <A extends { readonly id: string }, E>(
	first: Page<A> & { readonly total: number },
	read: (after: Cursor) => Effect.Effect<Page<A>, E>,
	refetchFirst?: () => Effect.Effect<Page<A> & { readonly total: number }, E>
) =>
	refetchFirst
		? collectReportPages(first, read).pipe(
				Effect.catchTag('ReportRowsChanged', () =>
					refetchFirst().pipe(Effect.flatMap((fresh) => collectReportPages(fresh, read)))
				)
			)
		: collectReportPages(first, read);

export const readAllPages = <A extends { readonly id: string }, E>(
	read: (after: Cursor | null) => Effect.Effect<Page<A> & { readonly total: number }, E>
) =>
	read(null).pipe(
		Effect.flatMap((first) =>
			reportPages(
				first,
				(after) => read(after),
				() => read(null)
			)
		)
	);

export type ReportReader<E> = {
	query<const R extends ReadRequestBase>(request: ReadRequest<R>): Effect.Effect<ReadAnswer<R>, E>;
};
/** Every related party, by its ledger code: the reports split related-party amounts out. */
const readRelatedParties = <E>(reader: ReportReader<E>) =>
	readAllPages((after) =>
		Effect.map(
			reader.query({
				parties: {
					where: { related_party: { eq: true } },
					fields: ['source', 'external_code'],
					limit: 1000,
					...(after ? { after } : {})
				}
			}),
			(page) => page.parties
		)
	);
const hydrateSalesLookups = <E>(reader: ReportReader<E>, facts: readonly ReportFact[]) => {
	const productIds = [
		...new Set(
			facts.flatMap((source) => {
				const line = source.order?.lines.find((row) => row.id === source.order_line);
				return line ? [line.product] : [];
			})
		)
	];
	const userIds = [
		...new Set(facts.flatMap((source) => (source.order ? [source.order.owner] : [])))
	];
	const standaloneSources = new Set<Id<'sys_integration'>>();
	const standaloneCustomerIds = new Set<string>();
	for (const source of facts) {
		const dimensions = standalone(source);
		if (dimensions?.customer_id) {
			standaloneSources.add(source.source);
			standaloneCustomerIds.add(dimensions.customer_id);
		}
	}
	const sources = [...standaloneSources];
	const customerIds = [...standaloneCustomerIds];
	return Effect.all(
		{
			products:
				productIds.length > 0
					? Effect.forEach(
							chunked(productIds, 500),
							(batch) =>
								readAllPages((after) =>
									Effect.map(
										reader.query({
											products: {
												where: { id: { in: batch } },
												fields: salesRead.products.fields,
												limit: 500,
												...(after ? { after } : {})
											}
										}),
										(page) => page.products
									)
								),
							{ concurrency: 4 }
						).pipe(Effect.map((pages) => pages.flat()))
					: Effect.succeed([]),
			parties:
				customerIds.length > 0 && sources.length > 0
					? Effect.forEach(
							chunked(customerIds, 500),
							(batch) =>
								readAllPages((after) =>
									Effect.map(
										reader.query({
											parties: {
												where: {
													source: { in: sources },
													external_code: { in: batch }
												},
												fields: salesRead.parties.fields,
												limit: 1000,
												...(after ? { after } : {})
											}
										}),
										(page) => page.parties
									)
								),
							{ concurrency: 4 }
						).pipe(Effect.map((pages) => pages.flat()))
					: Effect.succeed([]),
			sys_user:
				userIds.length > 0
					? Effect.forEach(
							chunked(userIds, 500),
							(batch) =>
								readAllPages((after) =>
									Effect.map(
										reader.query({
											sys_user: {
												output: 'directory',
												where: { id: { in: batch } },
												fields: salesRead.sys_user.fields,
												limit: 500,
												...(after ? { after } : {})
											}
										}),
										(page) => page.sys_user
									)
								),
							{ concurrency: 4 }
						).pipe(Effect.map((pages) => pages.flat()))
					: Effect.succeed([])
		},
		{ concurrency: 3 }
	);
};
const inRange = (on: string, range: SalesRange) =>
	!(range.from && on < range.from) && !(range.to && on > range.to);
const onSalesBasis = (kind: Row<'source_sales_lines'>['kind'], basis?: SalesBasis) =>
	basis === undefined ? kind !== 'invoice' : kindsOnBasis[basis].some((value) => value === kind);
const standalone = (source: ReportFact) => {
	if (source.kind !== 'invoice_only') return null;
	const origin = salesOrigin(source);
	return Option.isSome(origin) && origin.value.kind === 'invoice_only'
		? origin.value.source_dimensions
		: null;
};
const sourceOwner = (source: ReportFact) => {
	const employee = standalone(source)?.employee_id;
	return employee && employee !== '0' ? `${source.source}:${employee}` : String(source.source);
};
function salesFacts(answer: SalesAnswer, range: SalesRange) {
	const rows = answer.source_sales_lines.rows.filter(
		(source) => onSalesBasis(source.kind, range.basis) && inRange(source.business_on, range)
	);
	if (range.basis !== 'invoice') return rows.filter((source) => !standalone(source));
	// The verified ledger feed overlaps linked invoices. Count the linked detail once per ledger,
	// retaining its order, owner, payment evidence and cost. Bill numbers can repeat across ledgers.
	const linked = new Set(
		rows.flatMap((source) => {
			const detail =
				source.kind === 'invoice' &&
				source.order &&
				/^invoice:\d+:(\d+)$/.exec(source.external_code)?.[1];
			return detail ? [`${source.source}:invoice-only:${detail}`] : [];
		})
	);
	return rows.filter(
		(source) => !standalone(source) || !linked.has(`${source.source}:${source.external_code}`)
	);
}
/** Net sales after the agreed freight treatment, `null` while a needed amount is unknown. */
export function bookedNet(
	net: string | null,
	freight: string | null,
	treatment: Row<'orders'>['freight_treatment']
) {
	if (net === null) return null;
	if (treatment !== 'deduct') return BigDecimal.fromStringUnsafe(net);
	return freight === null
		? null
		: BigDecimal.subtract(BigDecimal.fromStringUnsafe(net), BigDecimal.fromStringUnsafe(freight));
}
export function bookedMargin(
	booked: BigDecimal.BigDecimal | null,
	denomination: string,
	cost: BigDecimal.BigDecimal | null,
	costCurrency: string | null,
	rate?: string | null
) {
	const costedNet =
		booked === null || !costCurrency
			? null
			: costCurrency === denomination
				? booked
				: rate && BigDecimal.isPositive(BigDecimal.fromStringUnsafe(rate))
					? BigDecimal.multiply(booked, BigDecimal.fromStringUnsafe(rate))
					: null;
	const digits = costCurrency ? currencyDigits(costCurrency) : null;
	const margin =
		cost === null || costedNet === null || digits === null
			? null
			: BigDecimal.scale(
					BigDecimal.round(BigDecimal.subtract(costedNet, cost), { scale: digits }),
					digits
				);
	return { costedNet, margin };
}
/** Sales and returns per source line for the selected dates, priced against its order line. */
export function salesDetail(answer: SalesAnswer, range: SalesRange = {}) {
	const byUser = new Map(answer.sys_user.rows.map((row) => [row.id, row.name]));
	const byProduct = new Map((answer.products?.rows ?? []).map((row) => [row.id, row]));
	const byPartyCode = new Map(
		(answer.parties?.rows ?? []).map((row) => [`${row.source}:${row.external_code}`, row])
	);
	return salesFacts(answer, range)
		.flatMap((source) => {
			const order = source.order ?? undefined;
			const dimensions = standalone(source);
			if (!order && !dimensions) return [];
			const line = order?.lines.find((row) => row.id === source.order_line);
			const product = line ? byProduct.get(line.product) : undefined;
			const standaloneParty =
				!order && dimensions?.customer_id
					? byPartyCode.get(`${source.source}:${dimensions.customer_id}`)
					: undefined;
			const net = source.net_amount,
				tax = source.tax_amount,
				freight = source.freight;
			const treatment = order?.freight_treatment ?? null;
			const denomination = order?.currency ?? source.currency;
			// Standalone invoice_only rows have no Fuselage sales order freight treatment; deduct freight only if known.
			const booked = treatment
				? bookedNet(net, freight, treatment)
				: dimensions && net !== null
					? freight === null
						? BigDecimal.fromStringUnsafe(net)
						: BigDecimal.subtract(
								BigDecimal.fromStringUnsafe(net),
								BigDecimal.fromStringUnsafe(freight)
							)
					: null;
			const digits = currencyDigits(denomination);
			const lotCost =
				source.lot_number && source.unit_cost != null
					? BigDecimal.multiply(
							BigDecimal.fromStringUnsafe(source.unit_cost),
							BigDecimal.fromStringUnsafe(source.quantity)
						)
					: null;
			const bookedCost =
				source.booked_cost == null ? null : BigDecimal.fromStringUnsafe(source.booked_cost);
			const cost = bookedCost ?? lotCost;
			const costCurrency =
				bookedCost !== null
					? (source.booked_cost_currency ?? null)
					: lotCost !== null
						? denomination
						: null;
			const costDigits = costCurrency ? currencyDigits(costCurrency) : null;
			// the margin is in the cost's currency: a foreign sale meets its base-currency cost at its Kingdee rate
			const rate = order?.kingdee?.exchange_rate;
			const seller = order?.kingdee && !order.kingdee.owner_verified ? null : order?.owner;
			const { costedNet, margin } = bookedMargin(booked, denomination, cost, costCurrency, rate);
			return [
				{
					source: source.source,
					order: order?.id ?? null,
					order_line: source.order_line ?? null,
					ordered_on: order?.ordered_on ?? null,
					product_code: line?.product_code ?? dimensions?.product_code ?? null,
					product: product?.id ?? null,
					product_category: product?.category ?? dimensions?.product_category ?? null,
					party: order?.party?.id ?? null,
					party_region:
						order?.party?.region ?? standaloneParty?.region ?? dimensions?.customer_region ?? null,
					related_party: order?.party?.related_party ?? standaloneParty?.related_party ?? false,
					owner: seller ?? null,
					source_owner: dimensions ? sourceOwner(source) : null,
					sold_price:
						net === null || BigDecimal.isZero(BigDecimal.fromStringUnsafe(source.quantity))
							? null
							: formatExact(
									BigDecimal.scale(
										BigDecimal.round(
											BigDecimal.divideUnsafe(
												BigDecimal.fromStringUnsafe(net),
												BigDecimal.fromStringUnsafe(source.quantity)
											),
											{ scale: 8 }
										),
										8
									),
									8
								),
					floor_net: line?.floor_net ?? null,
					order_number: order?.number ?? '',
					party_name: order?.party?.name ?? dimensions?.customer ?? '',
					product_name: line?.product_name ?? dimensions?.product ?? '',
					owner_name: (seller ? byUser.get(seller) : dimensions?.employee) ?? '',
					reference: source.reference,
					external_code: source.external_code,
					business_on: source.business_on,
					kind: source.kind,
					unit: source.unit,
					quantity: source.quantity,
					lot_number: source.lot_number,
					lot_unit_cost: source.unit_cost ?? null,
					cost: costDigits === null || cost === null ? null : formatExact(cost, costDigits),
					cost_currency: costCurrency,
					margin: margin && formatExact(margin, costDigits ?? digits),
					// the margin over positive booked net (net after deducted freight), in percent (returns do not invert sign)
					margin_rate:
						margin && costedNet && BigDecimal.isPositive(costedNet)
							? BigDecimal.format(
									BigDecimal.scale(
										BigDecimal.round(
											BigDecimal.divideUnsafe(
												BigDecimal.multiply(margin, BigDecimal.fromBigInt(100n)),
												costedNet
											),
											{ scale: 1 }
										),
										1
									)
								)
							: null,
					currency: denomination,
					freight_treatment: treatment,
					source_net: net,
					net: booked && formatExact(booked, digits),
					tax,
					freight,
					total:
						net === null || tax === null
							? null
							: formatExact(
									BigDecimal.sum(
										BigDecimal.fromStringUnsafe(net),
										BigDecimal.fromStringUnsafe(tax)
									),
									digits
								)
				}
			];
		})
		.sort(
			(a, b) =>
				b.business_on.localeCompare(a.business_on) ||
				a.reference.localeCompare(b.reference) ||
				a.external_code.localeCompare(b.external_code)
		);
}
/** The issued invoices of `orders` and the active payments against them: what each sales line was billed and collected. */
export const salesCollectionRead = (orders: readonly Id<'orders'>[]) =>
	({
		transactions: {
			where: { order: { in: orders }, kind: { eq: 'invoice' }, status: { eq: 'issued' } },
			fields: ['order', 'reference', 'issued_on', 'due_on', 'total', 'items'],
			limit: 1000
		},
		source_payments: {
			where: { order: { in: orders }, active: { eq: true } },
			fields: ['invoice', 'amount', 'settled_on'],
			limit: 1000
		}
	}) as const;
type CollectionAnswer = ReadAnswer<ReturnType<typeof salesCollectionRead>>;
export type Collection = 'uninvoiced' | 'unpaid' | 'partial' | 'paid';
/**
 * Each sales line with its invoices (an invoice line's own; a delivery's, by the delivery each bills), their latest
 * dates and how far they are collected. A line with no order has no invoice to follow.
 */
export function salesCollection<R extends ReturnType<typeof salesDetail>[number]>(
	rows: readonly R[],
	answer: CollectionAnswer
) {
	const settled = new Map<string, { amount: BigDecimal.BigDecimal; on: PlainDate }>();
	for (const payment of answer.source_payments.rows) {
		if (!payment.invoice) continue;
		const prior = settled.get(payment.invoice);
		settled.set(payment.invoice, {
			amount: BigDecimal.sum(
				prior?.amount ?? BigDecimal.fromBigInt(0n),
				BigDecimal.fromStringUnsafe(payment.amount)
			),
			on: prior && prior.on > payment.settled_on ? prior.on : payment.settled_on
		});
	}
	const byOrder = Map.groupBy(answer.transactions.rows, (invoice) => invoice.order);
	const latest = (dates: readonly (PlainDate | null)[]) =>
		dates.reduce<PlainDate | null>((max, on) => (on && (!max || on > max) ? on : max), null);
	const refBase = (ref: string) => {
		const slash = ref.lastIndexOf('/');
		return slash >= 0 ? ref.slice(0, slash) : ref;
	};
	return rows.map((row) => {
		const orderInvoices = row.order ? (byOrder.get(row.order) ?? []) : [];
		// a delivery's bills: its invoice, what reversed it and what replaced it
		const own =
			row.kind === 'invoice' || row.kind === 'invoice_only'
				? orderInvoices.filter((invoice) => invoice.reference === refBase(row.reference))
				: orderInvoices.filter((invoice) =>
						invoice.items?.some((item) => item.delivery === row.reference)
					);
		const standing = BigDecimal.sumAll(
			own.flatMap((invoice) =>
				(invoice.items ?? []).flatMap((item) =>
					item.delivery === row.reference ? [BigDecimal.fromStringUnsafe(item.quantity)] : []
				)
			)
		);
		// a bill that names only the order line stands for a shipment no bill of its own still covers
		const invoices =
			row.kind === 'shipment' && BigDecimal.isZero(standing)
				? orderInvoices.filter(
						(invoice) =>
							own.includes(invoice) ||
							invoice.items?.some((item) => !item.delivery && item.order_line_id === row.order_line)
					)
				: own;
		const bills = invoices.filter(
			(invoice) =>
				invoice.total && !BigDecimal.isNegative(BigDecimal.fromStringUnsafe(invoice.total))
		);
		const dated = bills.length ? bills : invoices;
		const billed = BigDecimal.sumAll(
			invoices.flatMap((invoice) =>
				invoice.total ? [BigDecimal.fromStringUnsafe(invoice.total)] : []
			)
		);
		const collected = BigDecimal.sumAll(
			invoices.flatMap((invoice) => {
				const paid = settled.get(invoice.id);
				return paid ? [paid.amount] : [];
			})
		);
		// reversed and not billed again
		const reversed =
			BigDecimal.isZero(billed) && BigDecimal.isZero(collected) && bills.length < invoices.length;
		const collection: Collection | null = !row.order
			? null
			: invoices.length === 0 || reversed
				? 'uninvoiced'
				: BigDecimal.isNegative(billed)
					? !BigDecimal.isNegative(collected)
						? 'unpaid'
						: BigDecimal.isGreaterThan(collected, billed)
							? 'partial'
							: 'paid'
					: !BigDecimal.isPositive(collected)
						? 'unpaid'
						: BigDecimal.isLessThan(collected, billed)
							? 'partial'
							: 'paid';
		return {
			...row,
			invoice_numbers:
				row.kind === 'invoice_only'
					? refBase(row.reference)
					: invoices.map((invoice) => invoice.reference).join(', '),
			invoiced_on:
				row.kind === 'invoice_only'
					? row.business_on
					: latest(dated.map((invoice) => invoice.issued_on)),
			due_on: latest(dated.map((invoice) => invoice.due_on)),
			collection,
			collected_on:
				collection === 'paid'
					? latest(invoices.map((invoice) => settled.get(invoice.id)?.on ?? null))
					: null
		};
	});
}
/** The purchase side of `lots`: their audited receipts and the purchase invoices billing them. */
export const purchaseChainRead = (lots: readonly string[]) =>
	({
		source_purchase_lines: {
			where: {
				lot_number: { in: lots },
				kind: { in: ['receipt', 'invoice'] },
				active: { eq: true }
			},
			fields: [
				'source',
				'kind',
				'external_code',
				'upstream',
				'reference',
				'business_on',
				'supplier_name',
				'product_code',
				'lot_number',
				'unit',
				'currency',
				'quantity',
				'net_amount',
				'order_reference',
				'billed_amount',
				'open_amount',
				'paid_on'
			],
			limit: 1000
		}
	}) as const;
type PurchaseLine = ReadAnswer<
	ReturnType<typeof purchaseChainRead>
>['source_purchase_lines']['rows'][number];
export type SupplierPayment = 'uninvoiced' | 'unpaid' | 'partial' | 'paid';
/**
 * Each sold line with where its lot came from: the purchase orders and suppliers that received it, its purchase
 * price (receipt cost over quantity, converted to the sales unit when compatible), its first receipt, the purchase
 * invoices billing those receipts and how far the supplier is paid. A line with no lot, or a lot no audited receipt
 * names, has no chain.
 */
export function purchaseChain<
	R extends {
		readonly product_code: string | null;
		readonly lot_number: string | null;
		readonly source?: string | null;
		readonly unit?: string | null;
	}
>(rows: readonly R[], lines: readonly PurchaseLine[]) {
	const bySourceLot = Map.groupBy(
		lines,
		(line) => `${line.source}:${line.product_code}:${line.lot_number}`
	);
	const byLot = Map.groupBy(lines, (line) => `${line.product_code}:${line.lot_number}`);
	const distinct = (values: readonly (string | null)[]) =>
		[...new Set(values.flatMap((value) => (value ? [value] : [])))].join(', ');
	const extreme = (
		dates: readonly (PlainDate | null)[],
		before: (a: PlainDate, b: PlainDate) => boolean
	) =>
		dates.reduce<PlainDate | null>(
			(found, on) => (on && (!found || before(on, found)) ? on : found),
			null
		);
	const sum = (values: readonly string[]) =>
		BigDecimal.sumAll(values.map((value) => BigDecimal.fromStringUnsafe(value)));
	return rows.map((row) => {
		const lot =
			row.product_code && row.lot_number
				? row.source
					? (bySourceLot.get(`${row.source}:${row.product_code}:${row.lot_number}`) ?? [])
					: (byLot.get(`${row.product_code}:${row.lot_number}`) ?? [])
				: [];
		const receipts = lot.filter((line) => line.kind === 'receipt');
		const received = new Set(receipts.map((line) => line.external_code));
		// A printed number can recur. Test every linked line and collapse only the display labels.
		const invoices = lot.filter(
			(line) => line.kind === 'invoice' && line.upstream !== null && received.has(line.upstream)
		);
		const targetUnit = row.unit ?? receipts[0]?.unit ?? null;
		const receiptCurrencies = new Set(
			receipts.flatMap((line) => (line.currency ? [line.currency] : []))
		);
		const purchasePriceCurrency =
			receiptCurrencies.size === 1 ? ([...receiptCurrencies][0] ?? null) : null;
		const convertedQuantities = receipts.map((line) => {
			const qty = BigDecimal.fromStringUnsafe(line.quantity);
			if (!targetUnit || !line.unit || sameUnit(line.unit, targetUnit)) return qty;
			const ratio = unitRatio(line.unit, targetUnit);
			return ratio === null ? null : BigDecimal.multiply(qty, ratio);
		});
		const unitsCompatible = convertedQuantities.every((q) => q !== null);
		const quantity = unitsCompatible
			? BigDecimal.sumAll(convertedQuantities.flatMap((q) => (q === null ? [] : [q])))
			: BigDecimal.fromBigInt(0n);
		const costs = receipts.flatMap((line) => (line.net_amount === null ? [] : [line.net_amount]));
		const states = new Set(
			invoices.map(({ open_amount, billed_amount }) => {
				if (open_amount === null || billed_amount === null) return null;
				const remaining = BigDecimal.fromStringUnsafe(open_amount);
				if (BigDecimal.isZero(remaining)) return 'paid' as const;
				return BigDecimal.equals(remaining, BigDecimal.fromStringUnsafe(billed_amount))
					? ('unpaid' as const)
					: ('partial' as const);
			})
		);
		const payment: SupplierPayment | null =
			!receipts.length || states.has(null)
				? null
				: states.size === 0
					? 'uninvoiced'
					: states.size === 1
						? (states.values().next().value ?? null)
						: 'partial';
		return {
			...row,
			order_reference: distinct(receipts.map((line) => line.order_reference)),
			supplier: distinct(receipts.map((line) => line.supplier_name)),
			purchase_price:
				costs.length === receipts.length &&
				receipts.length &&
				unitsCompatible &&
				receiptCurrencies.size <= 1 &&
				!BigDecimal.isZero(quantity)
					? BigDecimal.format(
							BigDecimal.scale(
								BigDecimal.round(BigDecimal.divideUnsafe(sum(costs), quantity), { scale: 4 }),
								4
							)
						)
					: null,
			purchase_price_currency:
				costs.length === receipts.length && receipts.length && unitsCompatible
					? purchasePriceCurrency
					: null,
			first_received_on: extreme(
				receipts.map((line) => line.business_on),
				(a, b) => a < b
			),
			purchase_invoices: distinct(invoices.map((line) => line.reference)),
			purchase_invoiced_on: extreme(
				invoices.map((line) => line.business_on),
				(a, b) => a > b
			),
			supplier_payment: payment,
			supplier_paid_on:
				payment === 'paid'
					? extreme(
							invoices.map((line) => line.paid_on),
							(a, b) => a > b
						)
					: null
		};
	});
}
export function chunked<T>(items: readonly T[], size = 500): T[][] {
	const out: T[][] = [];
	for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
	return out;
}
/**
 * Full paginated & chunked Sales Analysis read: never hits the live-view byte limit or 1,000-item `in` cap
 * across multi-month or full-year ranges, and joins billing/collection + upstream PO/lot purchase chains.
 */
export const readSalesAnalysis = <E>(
	reader: ReportReader<E>,
	range: {
		readonly from: PlainDate | null;
		readonly to: PlainDate | null;
		readonly basis: SalesBasis;
	},
	commercial: boolean,
	options: { readonly collection: boolean; readonly purchases: boolean }
) =>
	Effect.gen(function* () {
		const request = salesFactsReadDuring(range, commercial, 500);
		const facts = yield* readAllPages((after) =>
			Effect.map(
				reader.query({
					source_sales_lines: { ...request.source_sales_lines, ...(after ? { after } : {}) }
				}),
				(page) => page.source_sales_lines
			)
		);
		const lookups = yield* hydrateSalesLookups(reader, facts);
		const detail = salesDetail(
			{
				source_sales_lines: { rows: facts },
				products: { rows: lookups.products, total: lookups.products.length, next: null },
				parties: { rows: lookups.parties },
				sys_user: { rows: lookups.sys_user, total: lookups.sys_user.length, next: null }
			},
			{ basis: range.basis }
		);
		const orders = [...new Set(detail.flatMap((row) => row.order ?? []))];
		const lots = [...new Set(detail.flatMap((row) => row.lot_number ?? []))];
		const [collectionPages, purchasePages] = yield* Effect.all(
			[
				options.collection && orders.length > 0
					? Effect.forEach(
							chunked(orders, 500),
							(batch) => {
								const req = salesCollectionRead(batch);
								return Effect.all(
									{
										transactions: readAllPages((after) =>
											Effect.map(
												reader.query({
													transactions: {
														...req.transactions,
														...(after ? { after } : {})
													}
												}),
												(p) => p.transactions
											)
										),
										payments: readAllPages((after) =>
											Effect.map(
												reader.query({
													source_payments: {
														...req.source_payments,
														...(after ? { after } : {})
													}
												}),
												(p) => p.source_payments
											)
										)
									},
									{ concurrency: 2 }
								);
							},
							{ concurrency: 4 }
						)
					: Effect.succeed([]),
				options.purchases && lots.length > 0
					? Effect.forEach(
							chunked(lots, 500),
							(batch) => {
								const req = purchaseChainRead(batch);
								return readAllPages((after) =>
									Effect.map(
										reader.query({
											source_purchase_lines: {
												...req.source_purchase_lines,
												...(after ? { after } : {})
											}
										}),
										(p) => p.source_purchase_lines
									)
								);
							},
							{ concurrency: 4 }
						)
					: Effect.succeed([])
			],
			{ concurrency: 2 }
		);
		const allTx = collectionPages.flatMap((p) => p.transactions);
		const allPay = collectionPages.flatMap((p) => p.payments);
		const chained =
			options.collection && orders.length > 0
				? salesCollection(detail, {
						transactions: { rows: allTx, total: allTx.length, next: null },
						source_payments: { rows: allPay, total: allPay.length, next: null }
					})
				: detail.map((row) => ({
						...row,
						invoice_numbers: '',
						invoiced_on: null,
						due_on: null,
						collection: null,
						collected_on: null
					}));
		const purchaseLines = purchasePages.flat();
		return purchaseChain(chained, purchaseLines);
	});
/** The aging scope: one direction's documents, outside the ledgers a receivables or payables snapshot covers. */
const agingScope = (direction: 'sales' | 'purchasing', covered: readonly Id<'sys_integration'>[]) =>
	({
		order: { is: { direction: { eq: direction } } },
		...(covered.length ? { not: { source: { in: [...covered] } } } : {})
	}) as const;
const agingOrder = {
	fields: ['number', 'party', 'party_name', 'ledger'],
	ledger: { fields: ['name'] }
} as const;
/** The issued invoices on `as_of`, with their order. */
const agingInvoicesRead = (
	as_of: PlainDate,
	covered: readonly Id<'sys_integration'>[],
	direction: 'sales' | 'purchasing'
) =>
	({
		transactions: {
			where: {
				...agingScope(direction, covered),
				kind: { eq: 'invoice' },
				status: { eq: 'issued' },
				issued_on: { lte: as_of }
			},
			fields: ['source', 'order', 'reference', 'currency', 'total', 'issued_on', 'due_on'],
			limit: 500,
			order: agingOrder
		}
	}) as const;
/** What the active payments settled by `as_of` paid each invoice, summed in the read. */
const agingPaidRead = (
	as_of: PlainDate,
	covered: readonly Id<'sys_integration'>[],
	direction: 'sales' | 'purchasing'
) =>
	({
		source_payments: {
			where: {
				...agingScope(direction, covered),
				invoice: { is_null: false },
				settled_on: { lte: as_of },
				active: { eq: true }
			},
			aggregate: { by: ['invoice'], sum: ['amount'] },
			limit: 500
		}
	}) as const;
/** The active payments settled by `as_of` that no invoice applies to, with their order. */
const agingUnappliedRead = (
	as_of: PlainDate,
	covered: readonly Id<'sys_integration'>[],
	direction: 'sales' | 'purchasing'
) =>
	({
		source_payments: {
			where: {
				...agingScope(direction, covered),
				invoice: { is_null: true },
				settled_on: { lte: as_of },
				active: { eq: true }
			},
			fields: ['source', 'order', 'reference', 'currency', 'amount', 'settled_on'],
			limit: 500,
			order: agingOrder
		}
	}) as const;
type AgingAnswer = {
	readonly invoices: ReadAnswer<ReturnType<typeof agingInvoicesRead>>['transactions']['rows'];
	readonly paid: ReadAnswer<ReturnType<typeof agingPaidRead>>['source_payments']['rows'];
	readonly unapplied: ReadAnswer<ReturnType<typeof agingUnappliedRead>>['source_payments']['rows'];
};
/** Every page of a grouped read: buckets carry no id or total, so they are collected as read. */
const readAllBuckets = <A, E>(read: (after: Cursor | null) => Effect.Effect<Page<A>, E>) =>
	Stream.paginate<Cursor | null, A, E>(null, (after) =>
		Effect.map(read(after), (page) => [page.rows, Option.fromNullOr(page.next)] as const)
	).pipe(Stream.runCollect);
/**
 * The aging read on `as_of` outside the `covered` ledgers: every issued invoice, what each was paid, and the payments
 * no invoice applies to.
 */
export const readAging = <E>(
	reader: ReportReader<E>,
	as_of: PlainDate,
	covered: readonly Id<'sys_integration'>[] = [],
	direction: 'sales' | 'purchasing' = 'sales'
) => {
	const invoices = agingInvoicesRead(as_of, covered, direction).transactions;
	const paid = agingPaidRead(as_of, covered, direction).source_payments;
	const unapplied = agingUnappliedRead(as_of, covered, direction).source_payments;
	return Effect.all(
		{
			invoices: readAllPages((after) =>
				Effect.map(
					reader.query({ transactions: { ...invoices, ...(after ? { after } : {}) } }),
					(page) => page.transactions
				)
			),
			paid: readAllBuckets((after) =>
				Effect.map(
					reader.query({ source_payments: { ...paid, ...(after ? { after } : {}) } }),
					(page) => page.source_payments
				)
			),
			unapplied: readAllPages((after) =>
				Effect.map(
					reader.query({ source_payments: { ...unapplied, ...(after ? { after } : {}) } }),
					(page) => page.source_payments
				)
			)
		},
		{ concurrency: 3 }
	);
};
const receivablesRead = {
	source_receivables: {
		fields: ['source', 'shard', 'shard_count', 'currency', 'observed_at', 'entries'],
		source: { fields: ['name'] }
	}
} as const;
type ReceivablesSnapshot = ReadAnswer<typeof receivablesRead>['source_receivables']['rows'][number];

/** Each ledger's receivables snapshot without its entries: which ledgers it covers, and when it was taken. */
const receivablesHeadRead = {
	// eight shards a ledger, of the hundred ledgers the aging reads
	source_receivables: {
		fields: ['source', 'shard', 'shard_count', 'observed_at'],
		source: { fields: ['name'] },
		limit: 800
	}
} as const;
/** Compact recent mirror of `source_receivables` (~16 KB br): covers today, last month-end, and the prior month. */
export const recentReceivablesRead = {
	source_receivables: {
		fields: [
			'source',
			'shard',
			'shard_count',
			'currency',
			'observed_at',
			'recent_since',
			'recent_entries'
		],
		source: { fields: ['name'] },
		limit: 64
	}
} as const;
export type RecentReceivablesRow = ReadAnswer<
	typeof recentReceivablesRead
>['source_receivables']['rows'][number];

type Shard = {
	readonly source: { readonly id: Id<'sys_integration'> } | null;
	readonly shard: number;
	readonly shard_count: number;
};

/** A single-shard mirror and the first page of a split ledger both start at zero. Count each ledger independently. */
export function completeShards(rows: readonly Shard[]): boolean {
	const groups = new Map<string, { count: number; seen: Set<number> }>();
	for (const { source, shard, shard_count: count } of rows) {
		if (
			!source ||
			!Number.isInteger(count) ||
			!Number.isInteger(shard) ||
			shard < 0 ||
			shard >= count
		)
			return false;
		const group = groups.get(source.id) ?? { count, seen: new Set<number>() };
		if (group.count !== count || group.seen.has(shard)) return false;
		group.seen.add(shard);
		groups.set(source.id, group);
	}
	return groups.size > 0 && [...groups.values()].every(({ count, seen }) => seen.size === count);
}

export function recentSnapshots<
	R extends Shard & {
		readonly source: { readonly id: Id<'sys_integration'>; readonly name: string } | null;
		readonly recent_since: PlainDate | null;
		readonly recent_entries: readonly unknown[] | null;
	},
	E
>(
	rows: readonly (R & { readonly recent_entries: readonly E[] | null })[],
	integrationIds: readonly Id<'sys_integration'>[] | null,
	as_of: PlainDate
): (Omit<R, 'recent_entries'> & { readonly entries: readonly E[] })[] | null {
	if (!completeShards(rows) || integrationIds === null) return null;
	const covered = new Set(rows.flatMap((row) => row.source?.id ?? []));
	if (!integrationIds.every((id) => covered.has(id))) return null;
	const out: (Omit<R, 'recent_entries'> & { readonly entries: readonly E[] })[] = [];
	for (const row of rows) {
		if (row.recent_since === null || row.recent_entries === null || as_of < row.recent_since)
			return null;
		const { recent_entries, ...rest } = row;
		out.push({ ...rest, entries: recent_entries });
	}
	return out;
}

const readReceivablesForCutoff = <E>(reader: ReportReader<E>, as_of: PlainDate) =>
	Effect.gen(function* () {
		const recent = yield* readAllPages((after) =>
			Effect.map(
				reader.query({
					source_receivables: {
						...recentReceivablesRead.source_receivables,
						...(after ? { after } : {})
					}
				}),
				(page) => page.source_receivables
			)
		);
		if (
			completeShards(recent) &&
			recent.every(
				(row) =>
					row.recent_since !== null && row.recent_entries !== null && as_of >= row.recent_since
			)
		) {
			return recent.map((row) => ({
				id: row.id,
				source: row.source,
				shard: row.shard,
				shard_count: row.shard_count,
				currency: row.currency,
				observed_at: row.observed_at,
				entries: row.recent_entries ?? []
			}));
		}
		return yield* readReceivablesReport(reader);
	});

const readReceivablesReport = <E>(reader: ReportReader<E>) =>
	readAllPages((after) =>
		Effect.map(
			reader.query({
				source_receivables: {
					...receivablesRead.source_receivables,
					limit: 64,
					...(after ? { after } : {})
				}
			}),
			(page) => page.source_receivables
		)
	);

/** Enrich account-wide AR/AP snapshot invoices with local `transactions.id` and `orders.id`/`number` via indexed `(source, reference)` lookup. */
const fetchAgingOrderMatches = <E>(
	reader: ReportReader<E>,
	rows: readonly AgingDetail[],
	canReadTransactions: boolean,
	direction: 'sales' | 'purchasing'
) =>
	Effect.gen(function* () {
		const bySourceRef = new Map<
			string,
			{
				readonly invoice: Id<'transactions'> | null;
				readonly order: Id<'orders'> | null;
				readonly order_number: string;
			}
		>();
		if (!canReadTransactions) return bySourceRef;
		const targets = rows.filter(
			(row) => row.kind === 'open_item' && row.invoice === null && Boolean(row.reference)
		);
		const refs = [...new Set(targets.map((row) => row.reference))];
		const ledgers = [...new Set(targets.map((row) => row.ledger))];
		if (refs.length === 0 || ledgers.length === 0) return bySourceRef;
		const pages = yield* Effect.forEach(
			chunked(refs, 500),
			(batch) =>
				readAllPages((after) =>
					Effect.map(
						reader.query({
							transactions: {
								where: {
									source: { in: ledgers },
									kind: { eq: 'invoice' as const },
									status: { eq: 'issued' as const },
									order: { is: { direction: { eq: direction } } },
									reference: { in: batch }
								},
								fields: ['source', 'reference', 'order'],
								order: { fields: ['number'] },
								limit: 1000,
								...(after ? { after } : {})
							}
						}),
						(page) => page.transactions
					)
				),
			{ concurrency: 4 }
		);
		// A consolidated bill is still one open item. Avoid attributing its entire
		// balance or the invoice drill-down to whichever order the database read first.
		for (const [key, group] of Object.entries(
			Object.groupBy(pages.flat(), (tx) => `${tx.source}:${tx.reference}`)
		)) {
			const first = group?.[0];
			if (!first || !group) continue;
			const ids = new Set(group.map((tx) => tx.order?.id));
			const names = new Set(group.flatMap((tx) => (tx.order?.number ? [tx.order.number] : [])));
			bySourceRef.set(key, {
				invoice: group.length === 1 ? first.id : null,
				order: ids.size === 1 ? (first.order?.id ?? null) : null,
				order_number: [...names].sort().join(', ')
			});
		}
		return bySourceRef;
	});

export const enrichAgingOrders = <E>(
	reader: ReportReader<E>,
	rows: readonly AgingDetail[],
	canReadTransactions: boolean
): Effect.Effect<AgingDetail[], E | ReportRowsChanged> =>
	Effect.map(fetchAgingOrderMatches(reader, rows, canReadTransactions, 'sales'), (bySourceRef) => {
		if (bySourceRef.size === 0) return [...rows];
		return rows.map((row): AgingDetail => {
			if (row.kind !== 'open_item' || row.invoice !== null) return row;
			const match = bySourceRef.get(`${row.ledger}:${row.reference}`);
			if (!match) return row;
			return {
				...row,
				invoice: match.invoice,
				order: row.order ?? match.order,
				order_number:
					match.order === null && match.order_number
						? match.order_number
						: row.order_number || match.order_number
			};
		});
	});

const enrichPayableTransactions = <E>(
	reader: ReportReader<E>,
	rows: readonly PayableAgingDetail[],
	canReadTransactions: boolean
): Effect.Effect<PayableAgingDetail[], E | ReportRowsChanged> =>
	Effect.map(
		fetchAgingOrderMatches(reader, rows, canReadTransactions, 'purchasing'),
		(bySourceRef) => {
			if (bySourceRef.size === 0) return [...rows];
			return rows.map((row): PayableAgingDetail => {
				if (row.kind !== 'open_item' || row.invoice !== null) return row;
				const match = bySourceRef.get(`${row.ledger}:${row.reference}`);
				if (!match) return row;
				return {
					...row,
					invoice: match.invoice,
					order: row.order ?? match.order,
					order_number:
						match.order === null && match.order_number
							? match.order_number
							: row.order_number || match.order_number
				};
			});
		}
	);

/** Enrich AP snapshot invoices with PO numbers from `source_purchase_lines` (`invoice` -> `order_reference` or `upstream` receipt). */
const enrichPayablesOrders = <E>(
	reader: ReportReader<E>,
	rows: readonly PayableAgingDetail[],
	canReadPurchases: boolean
): Effect.Effect<PayableAgingDetail[], E | ReportRowsChanged> =>
	Effect.gen(function* () {
		if (!canReadPurchases) return [...rows];
		const targets = rows.filter(
			(row) => row.kind === 'open_item' && !row.order_number && Boolean(row.reference)
		);
		const refs = [...new Set(targets.map((row) => row.reference))];
		const ledgers = [...new Set(targets.map((row) => row.ledger))];
		if (refs.length === 0 || ledgers.length === 0) return [...rows];
		const invoicePages = yield* Effect.forEach(
			chunked(refs, 500),
			(batch) =>
				readAllPages((after) =>
					Effect.map(
						reader.query({
							source_purchase_lines: {
								where: {
									source: { in: ledgers },
									kind: { eq: 'invoice' as const },
									active: { eq: true },
									reference: { in: batch }
								},
								fields: ['source', 'reference', 'order_reference', 'upstream'],
								limit: 1000,
								...(after ? { after } : {})
							}
						}),
						(page) => page.source_purchase_lines
					)
				),
			{ concurrency: 4 }
		);
		const invoices = invoicePages.flat();
		const bySourceRef = new Map<string, Set<string>>();
		const add = (key: string, po: string) => {
			const names = bySourceRef.get(key) ?? new Set<string>();
			names.add(po);
			bySourceRef.set(key, names);
		};
		const upstreams = new Set<string>();
		for (const inv of invoices) {
			if (inv.order_reference) add(`${inv.source}:${inv.reference}`, inv.order_reference);
			else if (inv.upstream) upstreams.add(inv.upstream);
		}
		if (upstreams.size > 0) {
			const receiptPages = yield* Effect.forEach(
				chunked([...upstreams], 500),
				(batch) =>
					readAllPages((after) =>
						Effect.map(
							reader.query({
								source_purchase_lines: {
									where: {
										source: { in: ledgers },
										kind: { eq: 'receipt' as const },
										active: { eq: true },
										external_code: { in: batch }
									},
									fields: ['source', 'external_code', 'order_reference'],
									limit: 1000,
									...(after ? { after } : {})
								}
							}),
							(page) => page.source_purchase_lines
						)
					),
				{ concurrency: 4 }
			);
			const byReceipt = new Map<string, string>();
			for (const rec of receiptPages.flat()) {
				if (rec.order_reference)
					byReceipt.set(`${rec.source}:${rec.external_code}`, rec.order_reference);
			}
			for (const inv of invoices) {
				if (inv.order_reference || !inv.upstream) continue;
				const po = byReceipt.get(`${inv.source}:${inv.upstream}`);
				if (po) add(`${inv.source}:${inv.reference}`, po);
			}
		}
		if (bySourceRef.size === 0) return [...rows];
		return rows.map((row): PayableAgingDetail => {
			if (row.kind !== 'open_item' || row.order_number) return row;
			const po = bySourceRef.get(`${row.ledger}:${row.reference}`);
			return po ? { ...row, order_number: [...po].sort().join(', ') } : row;
		});
	});

export const enrichPayablesAging = <E>(
	reader: ReportReader<E>,
	rows: readonly PayableAgingDetail[],
	options: { readonly transactions: boolean; readonly purchases: boolean }
): Effect.Effect<PayableAgingDetail[], E | ReportRowsChanged> =>
	enrichPayableTransactions(reader, rows, options.transactions).pipe(
		Effect.flatMap((withTx) => enrichPayablesOrders(reader, withTx, options.purchases))
	);

/**
 * The aging entries on `as_of`, the receivables snapshot heads they used, and related-party keys.
 * `rows` is null for a cutoff before the snapshots' account history starts.
 */
export const readAgingAt = <E>(
	reader: ReportReader<E>,
	as_of: PlainDate,
	receivables: boolean,
	options: {
		readonly transactions?: boolean;
		readonly integrations?: boolean;
		readonly parties?: boolean;
	} = {}
) =>
	Effect.gen(function* () {
		const beforeHistory = as_of < earliestReceivablesCutoff;
		const emptySnapshots: ReceivablesSnapshot[] = [];
		const emptyHeads: ReadAnswer<typeof receivablesHeadRead>['source_receivables']['rows'] = [];
		const [snapshotResult, relatedParties, integrationPage] = yield* Effect.all(
			[
				receivables
					? beforeHistory
						? reader.query(receivablesHeadRead).pipe(
								Effect.map((a) => ({
									heads: a.source_receivables.rows,
									snapshots: emptySnapshots
								}))
							)
						: readReceivablesForCutoff(reader, as_of).pipe(
								Effect.map((snapshots) => ({ heads: snapshots, snapshots }))
							)
					: Effect.succeed({ heads: emptyHeads, snapshots: emptySnapshots }),
				options.parties !== false ? readRelatedParties(reader) : Effect.succeed([]),
				receivables && options.integrations !== false
					? reader.query({
							sys_integration: {
								where: { integration: { eq: 'kingdee' } },
								fields: ['id']
							}
						})
					: Effect.succeed(null)
			],
			{ concurrency: 3 }
		);
		const { heads, snapshots } = snapshotResult;
		const relatedKeys = new Set<string>();
		for (const party of relatedParties) {
			relatedKeys.add(`${party.source}:${party.external_code}`);
			relatedKeys.add(`${party.source}:${party.id}`);
		}
		if (heads.length > 0 && !completeShards(heads))
			return { heads, rows: null, relatedKeys, incomplete: true };
		if (heads.length > 0 && beforeHistory) return { heads, rows: null, relatedKeys };
		const covered = [...new Set(heads.flatMap((head) => head.source?.id ?? []))];
		const allCovered =
			heads.length > 0 &&
			integrationPage !== null &&
			integrationPage.sys_integration.rows.every((row) => covered.includes(row.id));
		if (allCovered) {
			const rows = yield* enrichAgingOrders(
				reader,
				receivablesDetails(snapshots, as_of),
				options.transactions !== false
			);
			return { heads, rows, relatedKeys };
		}
		const raw = agingDetails(yield* readAging(reader, as_of, covered), as_of, snapshots);
		const rows = yield* enrichAgingOrders(reader, raw, options.transactions !== false);
		return { heads, rows, relatedKeys };
	});
const AGING = [
	[0, 'not_due'],
	[30, '1_30'],
	[60, '31_60'],
	[90, '61_90'],
	[Infinity, 'over_90']
] as const;
export const agingBuckets = ['not_due', '1_30', '31_60', '61_90', 'over_90', 'undated'] as const;
const zero = '0';
/** Keep undated balances out of both current and past-due buckets. */
function agingBucket(due: PlainDate | null, cutoff: PlainDate): AgingBucket {
	if (due === null) return 'undated';
	const days = Duration.toDays(
		DateTime.distance(DateTime.makeUnsafe(due), DateTime.makeUnsafe(cutoff))
	);
	return AGING.find(([threshold]) => days <= threshold)?.[1] ?? 'over_90';
}
const agingAccount = (
	order: NonNullable<AgingAnswer['invoices'][number]['order']>,
	source: Id<'sys_integration'>
) => ({
	order: order.id,
	order_number: order.number,
	party: order.party,
	party_name: order.party_name ?? '',
	ledger: order.ledger?.id ?? source,
	ledger_name: order.ledger?.name ?? ''
});
/** Open issued invoices by due date. Only linked source settlements reduce an invoice. */
export function arAging(answer: AgingAnswer, as_of: PlainDate) {
	const paidByInvoice = new Map(
		answer.paid.flatMap(({ key, sum }) =>
			key.invoice ? [[key.invoice, BigDecimal.fromStringUnsafe(sum?.amount ?? '0')] as const] : []
		)
	);
	return answer.invoices.flatMap((invoice) => {
		const order = invoice.order;
		if (!order || invoice.total === null) return [];
		const total = BigDecimal.fromStringUnsafe(invoice.total);
		const raw = BigDecimal.subtract(
			total,
			paidByInvoice.get(invoice.id) ?? BigDecimal.fromBigInt(0n)
		);
		if (BigDecimal.isZero(raw)) return [];
		const balance = BigDecimal.isNegative(raw) ? zero : formatExact(raw);
		const credit =
			BigDecimal.isNegative(total) && BigDecimal.isNegative(raw)
				? formatExact(BigDecimal.negate(raw))
				: zero;
		const overpaid =
			!BigDecimal.isNegative(total) && BigDecimal.isNegative(raw)
				? formatExact(BigDecimal.negate(raw))
				: zero;
		return [
			{
				...agingAccount(order, invoice.source),
				kind: 'open_item' as const,
				contact_id: null,
				settlement: null,
				delivered_on: null,
				invoice: invoice.id,
				reference: invoice.reference,
				currency: invoice.currency,
				issued_on: invoice.issued_on,
				due_on: invoice.due_on,
				as_of,
				balance,
				overpaid,
				credit,
				unapplied: zero,
				bucket: agingBucket(invoice.due_on, as_of)
			}
		];
	});
}
/** The AR contact is the balance identity. Settlements after the cutoff restore its earlier position. */
export function receivablesDetails(
	snapshots: readonly ReceivablesSnapshot[],
	as_of: PlainDate
): AgingDetail[] {
	return snapshots.flatMap((snapshot) => {
		const digits = currencyDigits(snapshot.currency);
		return snapshot.entries.flatMap((entry): AgingDetail[] => {
			if (!snapshot.source || entry.business_on > as_of) return [];
			const amount = BigDecimal.scale(
				BigDecimal.round(
					BigDecimal.sumAll(
						[
							entry.remaining,
							...entry.settlements
								.filter((settlement) => settlement.on > as_of)
								.map((settlement) => settlement.amount)
						].map(BigDecimal.fromStringUnsafe)
					),
					{ scale: digits }
				),
				digits
			);
			if (BigDecimal.isZero(amount)) return [];
			const base = {
				order: null,
				contact_id: entry.contact_id,
				party: entry.customer_id,
				party_name: entry.customer,
				ledger: snapshot.source.id,
				ledger_name: snapshot.source.name,
				reference: entry.reference,
				currency: snapshot.currency,
				as_of,
				overpaid: zero
			};
			if (entry.kind === 'receipt') {
				return [
					{
						...base,
						kind: 'unapplied',
						order_number: '',
						settled_on: entry.business_on,
						balance: zero,
						credit: zero,
						unapplied: formatExact(amount),
						bucket: 'unapplied'
					}
				];
			}
			const isCredit = BigDecimal.isNegative(amount);
			const offsets = isCredit
				? (entry.offsets ?? [])
						.filter((offset) => offset.on > as_of)
						.map((offset) => ({
							target_contact_id: offset.target_contact_id,
							amount: offset.amount
						}))
				: [];
			return [
				{
					...base,
					kind: 'open_item',
					settlement: entry.settlement ?? null,
					delivered_on: entry.delivered_on ?? null,
					order_number: entry.order_number ?? '',
					...(isCredit && entry.linked_contact_id
						? { linked_contact_id: entry.linked_contact_id }
						: {}),
					...(!isCredit && entry.standalone ? { standalone: true } : {}),
					...(offsets.length ? { offsets } : {}),
					invoice: null,
					issued_on: entry.business_on,
					due_on: entry.kingdee_due_on ?? entry.due_on ?? null,
					kingdee_due_on: entry.kingdee_due_on ?? null,
					balance: isCredit ? zero : formatExact(amount),
					credit: isCredit ? formatExact(BigDecimal.negate(amount)) : zero,
					unapplied: zero,
					bucket: agingBucket(entry.kingdee_due_on ?? entry.due_on ?? null, as_of)
				}
			];
		});
	});
}
export function agingDetails(
	answer: AgingAnswer,
	as_of: PlainDate,
	snapshots: readonly ReceivablesSnapshot[] = []
): AgingDetail[] {
	const covered = new Set(snapshots.flatMap((snapshot) => snapshot.source?.id ?? []));
	return [
		...receivablesDetails(snapshots, as_of),
		...arAging(answer, as_of).filter((invoice) => !covered.has(invoice.ledger)),
		...answer.unapplied.flatMap((payment): AgingUnapplied[] =>
			!payment.order || covered.has(payment.source)
				? []
				: [
						{
							...agingAccount(payment.order, payment.source),
							kind: 'unapplied',
							contact_id: null,
							reference: payment.reference,
							currency: payment.currency,
							settled_on: payment.settled_on,
							as_of,
							balance: zero,
							overpaid: zero,
							credit: zero,
							unapplied: payment.amount,
							bucket: 'unapplied'
						}
					]
		)
	];
}
type AgingDetailBase = {
	order: Id<'orders'> | null;
	order_number: string;
	party: string;
	party_name: string;
	ledger: Id<'sys_integration'>;
	ledger_name: string;
	contact_id: string | null;
	reference: string;
	currency: Row<'transactions'>['currency'];
	as_of: PlainDate;
	balance: string;
	overpaid: string;
	credit: string;
	unapplied: string;
};
export type AgingOffsetTarget = {
	readonly target_contact_id: string;
	readonly amount: string;
};
export type AgingOpenItem = AgingDetailBase & {
	kind: 'open_item';
	invoice: Id<'transactions'> | null;
	issued_on: PlainDate | null;
	due_on: PlainDate | null;
	kingdee_due_on?: PlainDate | null;
	/** An account-wide entry's own settlement method and first delivery; a linked invoice has neither here. */
	settlement: string | null;
	delivered_on: PlainDate | null;
	/** Original invoice contact reversed by a red credit note. */
	linked_contact_id?: string | null;
	/** True when the Kingdee invoice has no upstream delivery or invoice (e.g. standalone VAT replacement). */
	standalone?: boolean;
	/** Recorded invoice-to-invoice offsets posted after `as_of`, giving exact historical matching. */
	offsets?: readonly AgingOffsetTarget[];
	bucket: AgingBucket;
};
export type AgingUnapplied = AgingDetailBase & {
	kind: 'unapplied';
	settled_on: PlainDate;
	bucket: 'unapplied';
};
export type AgingDetail = AgingOpenItem | AgingUnapplied;
export const agingGroup = (row: AgingDetail) =>
	JSON.stringify([row.ledger, row.party, row.currency]);
type AgingEstimate = {
	estimated_applied: string | null;
	estimated_balance: string | null;
};

/**
 * Two-phase adjustment-aware aging estimator within each `(ledger, party, currency)` group:
 *
 * Phase 1 (explicit adjustment netting) applies each open credit note to its exact target invoice(s)
 * before touching unrelated invoices:
 *   1a. Recorded Kingdee invoice-to-invoice offsets posted after `as_of` (`offsets`),
 *   1b. Direct reversed original invoice (`linked_contact_id`) for non-accrual-reversal credit notes,
 *   1c. Unique 1-to-1 (then exact-total split) standalone VAT replacement invoice(s) within 45 days
 *       for month-start accrual reversals (where the original accrual is already closed or dated the prior day),
 *   1d. Direct reversed original invoice (`linked_contact_id`) fallback for unmatched accrual reversals,
 *   1e. Open invoices on the same `order_number` (oldest due first).
 *
 * Phase 2 (deterministic FIFO) pools any remaining unlinked credit + signed unapplied cash + overpayments
 * (`max(0, remainingCredit + unapplied + overpaid)`) and applies oldest due date first (undated last,
 * tie-broken by contact id). This preserves exact `net` and `sum(buckets) + unaged = owed` for all inputs.
 */
export function estimateAging<R extends AgingDetail>(details: readonly R[]): (R & AgingEstimate)[] {
	type InvoiceSlot = {
		readonly row: AgingOpenItem;
		readonly contactId: string;
		readonly initial: BigDecimal.BigDecimal;
		remaining: BigDecimal.BigDecimal;
	};
	type CreditSlot = {
		readonly row: AgingOpenItem;
		readonly contactId: string;
		remaining: BigDecimal.BigDecimal;
	};
	const zeroDec = BigDecimal.fromBigInt(0n);
	const compareContactId = (a: string, b: string) => {
		const aNum = /^\d+$/.test(a);
		const bNum = /^\d+$/.test(b);
		if (aNum && bNum) {
			const ai = BigInt(a);
			const bi = BigInt(b);
			return ai < bi ? -1 : ai > bi ? 1 : 0;
		}
		return a.localeCompare(b);
	};
	const byInvoiceOrder = (
		a: { row: AgingOpenItem; contactId: string },
		b: { row: AgingOpenItem; contactId: string }
	) => {
		if (a.row.due_on !== b.row.due_on) {
			if (a.row.due_on === null) return 1;
			if (b.row.due_on === null) return -1;
			return a.row.due_on.localeCompare(b.row.due_on);
		}
		return compareContactId(a.contactId, b.contactId);
	};
	const byCreditOrder = (a: CreditSlot, b: CreditSlot) => {
		const ad = a.row.issued_on ?? '9999-12-31';
		const bd = b.row.issued_on ?? '9999-12-31';
		if (ad !== bd) return ad.localeCompare(bd);
		return compareContactId(a.contactId, b.contactId);
	};
	const isMonthStartAccrualReversal = (credit: CreditSlot, orig: InvoiceSlot | undefined) => {
		if (!orig) return true;
		if (!credit.row.issued_on || !orig.row.issued_on) return false;
		if (!credit.row.issued_on.endsWith('-01')) return false;
		return PlainDate.diffDays(credit.row.issued_on, orig.row.issued_on) === 1;
	};
	const standaloneCandidates = (invoices: readonly InvoiceSlot[], minDate: PlainDate | null) =>
		invoices.filter(
			(inv) =>
				inv.row.standalone === true &&
				BigDecimal.isPositive(inv.remaining) &&
				(minDate === null ||
					(inv.row.issued_on !== null &&
						inv.row.issued_on >= minDate &&
						PlainDate.diffDays(inv.row.issued_on, minDate) <= 45))
		);
	const groups = new Map<
		string,
		{
			invoices: InvoiceSlot[];
			byContactId: Map<string, InvoiceSlot>;
			credits: CreditSlot[];
			pool: BigDecimal.BigDecimal;
		}
	>();
	for (const row of details) {
		if (row.contact_id === null) continue;
		const key = agingGroup(row);
		const group = groups.get(key) ?? {
			invoices: [],
			byContactId: new Map<string, InvoiceSlot>(),
			credits: [],
			pool: zeroDec
		};
		const bal = BigDecimal.fromStringUnsafe(row.balance);
		const cred = BigDecimal.fromStringUnsafe(row.credit);
		if (row.kind === 'open_item' && BigDecimal.isPositive(bal)) {
			const slot: InvoiceSlot = {
				row,
				contactId: row.contact_id,
				initial: bal,
				remaining: bal
			};
			group.invoices.push(slot);
			group.byContactId.set(row.contact_id, slot);
		}
		if (row.kind === 'open_item' && BigDecimal.isPositive(cred)) {
			group.credits.push({ row, contactId: row.contact_id, remaining: cred });
		} else if (BigDecimal.isPositive(cred)) {
			// Unapplied-row credit (e.g. non-open_item credit edge case) joins the general pool.
			group.pool = BigDecimal.sum(group.pool, cred);
		}
		group.pool = BigDecimal.sum(
			BigDecimal.sum(group.pool, BigDecimal.fromStringUnsafe(row.unapplied)),
			BigDecimal.fromStringUnsafe(row.overpaid)
		);
		groups.set(key, group);
	}
	const applyTo = (
		credit: CreditSlot,
		target: InvoiceSlot,
		cap: BigDecimal.BigDecimal = credit.remaining
	) => {
		if (
			!BigDecimal.isPositive(credit.remaining) ||
			!BigDecimal.isPositive(target.remaining) ||
			!BigDecimal.isPositive(cap)
		)
			return;
		const bound = BigDecimal.isLessThan(credit.remaining, cap) ? credit.remaining : cap;
		const applied = BigDecimal.isLessThan(target.remaining, bound) ? target.remaining : bound;
		if (!BigDecimal.isPositive(applied)) return;
		credit.remaining = BigDecimal.subtract(credit.remaining, applied);
		target.remaining = BigDecimal.subtract(target.remaining, applied);
	};
	const estimates = new Map<AgingDetail, AgingEstimate>();
	for (const group of groups.values()) {
		group.invoices.sort(byInvoiceOrder);
		group.credits.sort(byCreditOrder);

		// 1a. Recorded Kingdee invoice-to-invoice offsets posted after cutoff (highest confidence).
		for (const credit of group.credits) {
			for (const offset of credit.row.offsets ?? []) {
				if (!BigDecimal.isPositive(credit.remaining)) break;
				const target = group.byContactId.get(offset.target_contact_id);
				if (!target) continue;
				applyTo(credit, target, BigDecimal.fromStringUnsafe(offset.amount));
			}
		}

		// 1b. Direct reversed original invoice for regular red credit notes (not month-start accrual reversals).
		for (const credit of group.credits) {
			if (!BigDecimal.isPositive(credit.remaining) || !credit.row.linked_contact_id) continue;
			const orig = group.byContactId.get(credit.row.linked_contact_id);
			if (orig && !isMonthStartAccrualReversal(credit, orig)) {
				applyTo(credit, orig);
			}
		}

		// 1c-single. Unique 1-to-1 standalone VAT replacement within 45 days for month-start accrual reversals.
		for (const credit of group.credits) {
			if (!BigDecimal.isPositive(credit.remaining) || !credit.row.linked_contact_id) continue;
			const orig = group.byContactId.get(credit.row.linked_contact_id);
			if (!isMonthStartAccrualReversal(credit, orig)) continue;
			const exactSingle = standaloneCandidates(group.invoices, credit.row.issued_on).filter((inv) =>
				BigDecimal.equals(inv.remaining, credit.remaining)
			);
			if (exactSingle.length === 1 && exactSingle[0]) {
				applyTo(credit, exactSingle[0]);
			}
		}

		// 1c-split. Exact total match across remaining standalone VAT replacements in the 45-day window.
		for (const credit of group.credits) {
			if (!BigDecimal.isPositive(credit.remaining) || !credit.row.linked_contact_id) continue;
			const orig = group.byContactId.get(credit.row.linked_contact_id);
			if (!isMonthStartAccrualReversal(credit, orig)) continue;
			const standalones = standaloneCandidates(group.invoices, credit.row.issued_on);
			if (standalones.length > 1) {
				const standaloneSum = BigDecimal.sumAll(standalones.map((inv) => inv.remaining));
				if (BigDecimal.equals(standaloneSum, credit.remaining)) {
					for (const inv of standalones) applyTo(credit, inv);
				}
			}
		}

		// 1d. Fallback to direct reversed original invoice for accrual reversals with no matching replacement.
		for (const credit of group.credits) {
			if (!BigDecimal.isPositive(credit.remaining) || !credit.row.linked_contact_id) continue;
			const orig = group.byContactId.get(credit.row.linked_contact_id);
			if (orig) applyTo(credit, orig);
		}

		// 1e. Same-order positive invoices (e.g. return-DO red credit note), oldest due first.
		for (const credit of group.credits) {
			if (BigDecimal.isPositive(credit.remaining) && credit.row.order_number) {
				for (const inv of group.invoices) {
					if (!BigDecimal.isPositive(credit.remaining)) break;
					if (inv.row.order_number === credit.row.order_number) applyTo(credit, inv);
				}
			}
			// Unlinked or excess credit spills into Phase 2's general pool.
			if (BigDecimal.isPositive(credit.remaining)) {
				group.pool = BigDecimal.sum(group.pool, credit.remaining);
			}
		}

		// Phase 2: apply remaining pool (unlinked credits + signed unapplied cash + overpayments) FIFO.
		let available = BigDecimal.isNegative(group.pool) ? zeroDec : group.pool;
		for (const invoice of group.invoices) {
			if (BigDecimal.isPositive(available) && BigDecimal.isPositive(invoice.remaining)) {
				const applied = BigDecimal.isLessThan(invoice.remaining, available)
					? invoice.remaining
					: available;
				available = BigDecimal.subtract(available, applied);
				invoice.remaining = BigDecimal.subtract(invoice.remaining, applied);
			}
			const totalApplied = BigDecimal.subtract(invoice.initial, invoice.remaining);
			estimates.set(invoice.row, {
				estimated_applied: formatExact(totalApplied),
				estimated_balance: formatExact(invoice.remaining)
			});
		}
	}
	return details.map((row) => {
		const estimate =
			row.contact_id !== null && BigDecimal.isPositive(BigDecimal.fromStringUnsafe(row.credit))
				? {
						estimated_applied: formatExact(
							BigDecimal.negate(BigDecimal.fromStringUnsafe(row.credit))
						),
						estimated_balance: zero
					}
				: estimates.get(row);
		return { estimated_applied: null, estimated_balance: null, ...row, ...estimate };
	});
}

type AgingBucket = (typeof agingBuckets)[number];
type AgingSummary = Pick<AgingDetail, 'party_name' | 'ledger_name' | 'currency' | 'as_of'> &
	Record<AgingBucket, string> & {
		group: string;
		balance: string;
		overpaid: string;
		credit: string;
		unapplied: string;
		net: string;
		estimated_balance: string | null;
	};
/** The account net always uses actual balances. Estimated amounts only affect the invoice buckets. */
export function agingSummary(details: readonly (AgingDetail & Partial<AgingEstimate>)[]) {
	const groups = new Map<string, AgingSummary>();
	for (const row of details) {
		const group = agingGroup(row);
		const summary = groups.get(group) ?? {
			group,
			party_name: row.party_name,
			ledger_name: row.ledger_name,
			currency: row.currency,
			as_of: row.as_of,
			balance: zero,
			overpaid: zero,
			credit: zero,
			unapplied: zero,
			net: zero,
			estimated_balance: null,
			not_due: zero,
			undated: zero,
			'1_30': zero,
			'31_60': zero,
			'61_90': zero,
			over_90: zero
		};
		for (const field of ['balance', 'overpaid', 'credit', 'unapplied'] as const) {
			const total = BigDecimal.sum(
				BigDecimal.fromStringUnsafe(summary[field]),
				BigDecimal.fromStringUnsafe(row[field])
			);
			summary[field] = formatExact(total);
		}
		if (row.estimated_balance != null) {
			const total = BigDecimal.sum(
				BigDecimal.fromStringUnsafe(summary.estimated_balance ?? zero),
				BigDecimal.fromStringUnsafe(row.estimated_balance)
			);
			summary.estimated_balance = formatExact(total);
		}
		if (row.bucket !== 'unapplied') {
			const total = BigDecimal.sum(
				BigDecimal.fromStringUnsafe(summary[row.bucket]),
				BigDecimal.fromStringUnsafe(row.estimated_balance ?? row.balance)
			);
			summary[row.bucket] = formatExact(total);
		}
		groups.set(group, summary);
	}
	return [...groups.values()]
		.map((row) => {
			const net = [row.unapplied, row.overpaid, row.credit].reduce(
				(net, amount) => BigDecimal.subtract(net, BigDecimal.fromStringUnsafe(amount)),
				BigDecimal.fromStringUnsafe(row.balance)
			);
			return {
				...row,
				net: formatExact(net),
				// Reversed payments can leave a positive position without any invoice to age.
				unaged: formatExact(
					BigDecimal.max(
						BigDecimal.fromBigInt(0n),
						BigDecimal.subtract(
							net,
							BigDecimal.sumAll(agingBuckets.map((k) => BigDecimal.fromStringUnsafe(row[k])))
						)
					)
				)
			};
		})
		.sort(
			(a, b) =>
				a.party_name.localeCompare(b.party_name) ||
				a.currency.localeCompare(b.currency) ||
				a.ledger_name.localeCompare(b.ledger_name)
		);
}
/** Each currency's customers owing past due on the aging cutoff, and the sum of their overdue buckets. */
export const overdueTotals = (summary: readonly AgingSummary[]) =>
	[...Map.groupBy(summary, (row) => row.currency)].flatMap(([currency, group]) => {
		const owed = group
			.map((row) =>
				BigDecimal.sumAll(
					(['1_30', '31_60', '61_90', 'over_90'] as const).map((bucket) =>
						BigDecimal.fromStringUnsafe(row[bucket])
					)
				)
			)
			.filter(BigDecimal.isPositive);
		return owed.length
			? [{ currency, customers: owed.length, overdue: BigDecimal.format(BigDecimal.sumAll(owed)) }]
			: [];
	});
/** Whole days `due` lies before `on`; zero when it is not past due or has no due date. */
export const daysOverdue = (due: PlainDate | null, on: PlainDate) =>
	due === null || due >= on
		? 0
		: Duration.toDays(DateTime.distance(DateTime.makeUnsafe(due), DateTime.makeUnsafe(on)));
const creditRead = {
	credit_snapshots: {
		fields: ['source', 'currency', 'credit_limit', 'credit_used', 'credit_hold', 'as_of'],
		party: { fields: ['name', 'external_code'] },
		limit: 1000
	}
} as const;
type CreditSnapshot = ReadAnswer<typeof creditRead>['credit_snapshots']['rows'][number];
/** Every customer's Kingdee credit position, with the party it names: every page. */
export const readCreditSnapshots = <E>(reader: ReportReader<E>) =>
	readAllPages((after) =>
		Effect.map(
			reader.query({
				credit_snapshots: { ...creditRead.credit_snapshots, ...(after ? { after } : {}) }
			}),
			(page) => page.credit_snapshots
		)
	);
/**
 * Every customer who currently owes money or holds an active credit exception `on` a day: combines Kingdee
 * `credit_snapshots` (limit, used, available, hold) with open receivables (`aging`, both current and overdue).
 */
export function creditPositions(
	snapshots: readonly CreditSnapshot[],
	aging: readonly (AgingDetail & Partial<AgingEstimate>)[],
	on: PlainDate,
	relatedKeys?: ReadonlySet<string>
) {
	const openInvoices = aging.flatMap((row) => {
		if (row.kind === 'unapplied') return [];
		const balance = row.estimated_balance ?? row.balance;
		if (!BigDecimal.isPositive(BigDecimal.fromStringUnsafe(balance))) return [];
		return [
			{
				...row,
				balance,
				customer: `${row.ledger}:${row.party}:${row.currency}`,
				days_overdue: daysOverdue(row.due_on, on)
			}
		];
	});
	const byCustomer = Map.groupBy(openInvoices, (row) => row.customer);
	const zeroDec = BigDecimal.fromBigInt(0n);
	const netByCustomer = new Map<
		string,
		{
			readonly first: AgingDetail;
			net: BigDecimal.BigDecimal;
		}
	>();
	for (const row of aging) {
		const customerKey = `${row.ledger}:${row.party}:${row.currency}`;
		const entry = netByCustomer.get(customerKey) ?? { first: row, net: zeroDec };
		const delta = [row.unapplied, row.overpaid, row.credit].reduce(
			(acc, amount) => BigDecimal.subtract(acc, BigDecimal.fromStringUnsafe(amount)),
			BigDecimal.fromStringUnsafe(row.balance)
		);
		entry.net = BigDecimal.sum(entry.net, delta);
		netByCustomer.set(customerKey, entry);
	}
	const unagedByCustomer = new Map<string, BigDecimal.BigDecimal>();
	for (const [customerKey, { net }] of netByCustomer) {
		const open = byCustomer.get(customerKey) ?? [];
		const openSum = open.length
			? BigDecimal.sumAll(open.map((inv) => BigDecimal.fromStringUnsafe(inv.balance)))
			: zeroDec;
		const unaged = BigDecimal.subtract(net, openSum);
		if (BigDecimal.isPositive(unaged)) unagedByCustomer.set(customerKey, unaged);
	}
	const credit = snapshots.map((snapshot) => {
		const keys = [
			...new Set(
				[snapshot.party?.id, snapshot.party?.external_code].flatMap((id) =>
					id ? [`${snapshot.source}:${id}:${snapshot.currency}`] : []
				)
			)
		];
		const partyKeys = [
			...new Set(
				[snapshot.party?.id, snapshot.party?.external_code].flatMap((id) =>
					id ? [`${snapshot.source}:${id}`] : []
				)
			)
		];
		const over =
			snapshot.credit_limit !== null && snapshot.credit_used !== null
				? BigDecimal.subtract(
						BigDecimal.fromStringUnsafe(snapshot.credit_used),
						BigDecimal.fromStringUnsafe(snapshot.credit_limit)
					)
				: null;
		const available =
			snapshot.credit_limit !== null && snapshot.credit_used !== null
				? BigDecimal.subtract(
						BigDecimal.fromStringUnsafe(snapshot.credit_limit),
						BigDecimal.fromStringUnsafe(snapshot.credit_used)
					)
				: null;
		return {
			keys,
			party_id: snapshot.party?.id ?? null,
			party_name: snapshot.party?.name ?? '',
			related_party: Boolean(relatedKeys && partyKeys.some((k) => relatedKeys.has(k))),
			currency: snapshot.currency,
			held: snapshot.credit_hold,
			credit_limit: snapshot.credit_limit,
			credit_used: snapshot.credit_used,
			credit_available: available
				? fixedDecimal(available, currencyDigits(snapshot.currency))
				: null,
			over_limit: over && BigDecimal.isPositive(over) ? BigDecimal.format(over) : null
		};
	});
	const named = new Set(credit.flatMap((row) => row.keys));
	const uncoveredKeys = new Set([...byCustomer.keys(), ...unagedByCustomer.keys()]);
	const uncovered = [...uncoveredKeys].flatMap((key) => {
		if (named.has(key)) return [];
		const first = byCustomer.get(key)?.[0] ?? netByCustomer.get(key)?.first;
		if (!first) return [];
		return [
			{
				keys: [key],
				party_id: null,
				party_name: first.party_name,
				related_party: Boolean(relatedKeys?.has(`${first.ledger}:${first.party}`)),
				currency: first.currency,
				held: false,
				credit_limit: null,
				credit_used: null,
				credit_available: null,
				over_limit: null
			}
		];
	});
	const customers = [...credit, ...uncovered]
		.map((row) => {
			const open = row.keys.flatMap((key) => byCustomer.get(key) ?? []);
			const unagedParts = row.keys.flatMap((key) => {
				const value = unagedByCustomer.get(key);
				return value ? [value] : [];
			});
			const overdueRows = open.filter((invoice) => invoice.days_overdue > 0);
			const notDueRows = open.filter(
				(invoice) => invoice.due_on !== null && invoice.days_overdue === 0
			);
			const owedParts = [
				...open.map((invoice) => BigDecimal.fromStringUnsafe(invoice.balance)),
				...unagedParts
			];
			const totalOwed = owedParts.length ? BigDecimal.sumAll(owedParts) : null;
			const notDueSum = notDueRows.length
				? BigDecimal.sumAll(
						notDueRows.map((invoice) => BigDecimal.fromStringUnsafe(invoice.balance))
					)
				: null;
			const overdueSum = overdueRows.length
				? BigDecimal.sumAll(
						overdueRows.map((invoice) => BigDecimal.fromStringUnsafe(invoice.balance))
					)
				: null;
			const reasons = [
				...(row.held ? (['held'] as const) : []),
				...(row.over_limit !== null ? (['over_limit'] as const) : []),
				...(overdueSum !== null ? (['overdue'] as const) : [])
			];
			const digits = currencyDigits(row.currency);
			return {
				...row,
				owed: totalOwed ? fixedDecimal(totalOwed, digits) : null,
				not_due: notDueSum ? fixedDecimal(notDueSum, digits) : null,
				overdue: overdueSum ? fixedDecimal(overdueSum, digits) : null,
				oldest_overdue: overdueRows.length
					? Math.max(...overdueRows.map((invoice) => invoice.days_overdue))
					: null,
				reasons,
				is_exception: reasons.length > 0
			};
		})
		.filter(
			(row) =>
				row.is_exception ||
				(row.owed !== null && BigDecimal.isPositive(BigDecimal.fromStringUnsafe(row.owed))) ||
				(row.credit_used !== null &&
					BigDecimal.isPositive(BigDecimal.fromStringUnsafe(row.credit_used)))
		)
		.toSorted((a, b) => {
			const aAmt = BigDecimal.fromStringUnsafe(a.owed ?? a.credit_used ?? '0');
			const bAmt = BigDecimal.fromStringUnsafe(b.owed ?? b.credit_used ?? '0');
			return (
				Number(b.held) - Number(a.held) ||
				(b.oldest_overdue ?? 0) - (a.oldest_overdue ?? 0) ||
				BigDecimal.Order(bAmt, aAmt) ||
				a.party_name.localeCompare(b.party_name)
			);
		});
	return { customers, invoices: openInvoices };
}
// A customer-level exception applies to all open invoices of that customer, including those not yet due.
export function creditScope<
	T extends { readonly keys: readonly string[] },
	I extends { readonly customer: string }
>(customers: readonly T[], invoices: readonly I[], selected: readonly string[] | null) {
	const scoped = selected
		? customers.filter((r) => r.keys.some((k) => selected.includes(k)))
		: customers;
	const keys = new Set(scoped.flatMap((r) => r.keys));
	return { customers: scoped, invoices: invoices.filter((r) => keys.has(r.customer)) };
}
/** Each currency's credit summary: customers owing, total receivable owed, not due, overdue, and over-limit amounts. */
export const creditPositionTotals = (
	customers: readonly Pick<
		ReturnType<typeof creditPositions>['customers'][number],
		'currency' | 'owed' | 'not_due' | 'overdue' | 'over_limit'
	>[]
) =>
	[...Map.groupBy(customers, (row) => row.currency)].map(([currency, group]) => ({
		currency,
		customers: group.length,
		figures: (['owed', 'not_due', 'overdue', 'over_limit'] as const).map((field) => ({
			field,
			value: fixedDecimal(
				BigDecimal.sumAll(
					group.flatMap((row) => {
						// Unbilled deliveries can consume credit even when the customer has no open invoices.
						const raw = row[field];
						return raw ? [BigDecimal.fromStringUnsafe(raw)] : [];
					})
				),
				currencyDigits(currency)
			)
		}))
	}));
/* ── Payables aging (AP) ─────────────────────────────────────────────────────────────────── */

const payablesRead = {
	source_payables: {
		fields: ['source', 'shard', 'shard_count', 'currency', 'observed_at', 'entries', 'accruals'],
		source: { fields: ['name'] }
	}
} as const;
type PayablesSnapshot = ReadAnswer<typeof payablesRead>['source_payables']['rows'][number];

/** Each ledger's payables snapshot head (without entries): covered ledgers, timestamp and GL 2202.03 accruals. */
const payablesHeadRead = {
	// eight shards a ledger, of the hundred ledgers the aging reads
	source_payables: {
		fields: ['source', 'shard', 'shard_count', 'currency', 'observed_at', 'accruals'],
		source: { fields: ['name'] },
		limit: 800
	}
} as const;

/** Compact recent mirror of `source_payables` (~9 KB br): covers today, last month-end, and the prior month. */
export const recentPayablesRead = {
	source_payables: {
		fields: [
			'source',
			'shard',
			'shard_count',
			'currency',
			'observed_at',
			'accruals',
			'recent_since',
			'recent_entries'
		],
		source: { fields: ['name'] },
		limit: 64
	}
} as const;
export type RecentPayablesRow = ReadAnswer<
	typeof recentPayablesRead
>['source_payables']['rows'][number];

const readPayablesForCutoff = <E>(reader: ReportReader<E>, as_of: PlainDate) =>
	Effect.gen(function* () {
		const recent = yield* readAllPages((after) =>
			Effect.map(
				reader.query({
					source_payables: {
						...recentPayablesRead.source_payables,
						...(after ? { after } : {})
					}
				}),
				(page) => page.source_payables
			)
		);
		if (
			completeShards(recent) &&
			recent.every(
				(row) =>
					row.recent_since !== null && row.recent_entries !== null && as_of >= row.recent_since
			)
		) {
			return recent.map((row) => ({
				id: row.id,
				source: row.source,
				shard: row.shard,
				shard_count: row.shard_count,
				currency: row.currency,
				observed_at: row.observed_at,
				accruals: row.accruals,
				entries: row.recent_entries ?? []
			}));
		}
		return yield* readPayablesReport(reader);
	});

export function payableAccrualsFor(
	heads: readonly Pick<RecentPayablesRow, 'source' | 'shard' | 'currency' | 'accruals'>[],
	as_of: PlainDate
): PayableAccrualSummary[] {
	const period = as_of.slice(0, 7);
	return heads.flatMap((head) => {
		if (head.shard !== 0 || !head.source || !head.accruals) return [];
		const found = head.accruals
			.filter((item) => item.period <= period)
			.toSorted((a, b) => b.period.localeCompare(a.period))[0];
		return found
			? [
					{
						ledger: head.source.id,
						ledger_name: head.source.name,
						currency: head.currency,
						period: found.period,
						amount: found.amount
					}
				]
			: [];
	});
}

const readPayablesReport = <E>(reader: ReportReader<E>) =>
	readAllPages((after) =>
		Effect.map(
			reader.query({
				source_payables: {
					...payablesRead.source_payables,
					limit: 64,
					...(after ? { after } : {})
				}
			}),
			(page) => page.source_payables
		)
	);

/** Roll back AP open-item balances to `as_of` using post-cutoff settlements; reuses `AgingDetail` and AR aging math. */
export function payablesDetails(
	snapshots: readonly PayablesSnapshot[],
	as_of: PlainDate
): PayableAgingDetail[] {
	return snapshots.flatMap((snapshot) =>
		snapshot.entries.flatMap((entry): PayableAgingDetail[] => {
			if (!snapshot.source || entry.business_on > as_of) return [];
			const digits = currencyDigits(snapshot.currency);
			const amount = BigDecimal.scale(
				BigDecimal.round(
					BigDecimal.sumAll(
						[
							entry.remaining,
							...entry.settlements
								.filter((settlement) => settlement.on > as_of)
								.map((settlement) => settlement.amount)
						].map(BigDecimal.fromStringUnsafe)
					),
					{ scale: digits, mode: 'half-from-zero' }
				),
				digits
			);
			if (BigDecimal.isZero(amount)) return [];
			const formatted = (value: BigDecimal.BigDecimal) => fixedDecimal(value, digits);
			const base = {
				order: null,
				contact_id: entry.contact_id,
				party: entry.supplier_id,
				party_name: entry.supplier,
				ledger: snapshot.source.id,
				ledger_name: snapshot.source.name,
				reference: entry.reference,
				currency: snapshot.currency,
				as_of,
				overpaid: zero
			};
			if (entry.kind === 'payment') {
				return [
					{
						...base,
						kind: 'unapplied',
						entry_kind: 'payment',
						order_number: '',
						settled_on: entry.business_on,
						balance: zero,
						credit: zero,
						unapplied: formatted(amount),
						bucket: 'unapplied'
					}
				];
			}
			const isCredit = BigDecimal.isNegative(amount);
			const offsets = isCredit
				? (entry.offsets ?? [])
						.filter((offset) => offset.on > as_of)
						.map((offset) => ({
							target_contact_id: offset.target_contact_id,
							amount: offset.amount
						}))
				: [];
			return [
				{
					...base,
					kind: 'open_item',
					entry_kind: entry.kind,
					settlement: entry.settlement ?? null,
					delivered_on: entry.received_on ?? null,
					order_number: entry.order_number ?? '',
					...(isCredit && entry.linked_contact_id
						? { linked_contact_id: entry.linked_contact_id }
						: {}),
					...(!isCredit && entry.standalone ? { standalone: true } : {}),
					...(offsets.length ? { offsets } : {}),
					invoice: null,
					issued_on: entry.business_on,
					due_on: entry.kingdee_due_on ?? entry.due_on ?? null,
					kingdee_due_on: entry.kingdee_due_on ?? null,
					balance: isCredit ? zero : formatted(amount),
					credit: isCredit ? formatted(BigDecimal.negate(amount)) : zero,
					unapplied: zero,
					bucket: agingBucket(entry.kingdee_due_on ?? entry.due_on ?? null, as_of)
				}
			];
		})
	);
}

export type PayableAgingDetail =
	| (AgingOpenItem & { readonly entry_kind?: 'invoice' | 'expense' })
	| (AgingUnapplied & { readonly entry_kind?: 'payment' });

function payableAgingDetails(
	answer: AgingAnswer,
	as_of: PlainDate,
	snapshots: readonly PayablesSnapshot[] = []
): PayableAgingDetail[] {
	const covered = new Set(snapshots.flatMap((snapshot) => snapshot.source?.id ?? []));
	return [
		...payablesDetails(snapshots, as_of),
		...arAging(answer, as_of)
			.filter((invoice) => !covered.has(invoice.ledger))
			.map((invoice): PayableAgingDetail => ({ ...invoice, entry_kind: 'invoice' })),
		...answer.unapplied.flatMap((payment): PayableAgingDetail[] =>
			!payment.order || covered.has(payment.source)
				? []
				: [
						{
							...agingAccount(payment.order, payment.source),
							kind: 'unapplied',
							contact_id: null,
							entry_kind: 'payment',
							reference: payment.reference,
							currency: payment.currency,
							settled_on: payment.settled_on,
							as_of,
							balance: zero,
							overpaid: zero,
							credit: zero,
							unapplied: payment.amount,
							bucket: 'unapplied'
						}
					]
		)
	];
}

export type PayableAccrualSummary = {
	readonly ledger: Id<'sys_integration'>;
	readonly ledger_name: string;
	readonly currency: Row<'source_payables'>['currency'];
	readonly period: string;
	readonly amount: string;
};

/**
 * Payables aging entries on `as_of`, snapshot heads, GL 2202.03 accrued-not-invoiced period totals,
 * and the set of related-party keys (`${source}:${external_code}` and `${source}:${party_id}`).
 * `rows` is null for a cutoff before the snapshots' account history starts.
 */
export const readPayablesAgingAt = <E>(
	reader: ReportReader<E>,
	as_of: PlainDate,
	payables: boolean,
	options: {
		readonly transactions?: boolean;
		readonly integrations?: boolean;
		readonly purchases?: boolean;
		readonly parties?: boolean;
	} = {}
) =>
	Effect.gen(function* () {
		const beforeHistory = as_of < earliestPayablesCutoff;
		const emptySnapshots: PayablesSnapshot[] = [];
		const emptyHeads: ReadAnswer<typeof payablesHeadRead>['source_payables']['rows'] = [];
		const [snapshotResult, relatedParties, integrationPage] = yield* Effect.all(
			[
				payables
					? beforeHistory
						? reader
								.query(payablesHeadRead)
								.pipe(
									Effect.map((a) => ({ heads: a.source_payables.rows, snapshots: emptySnapshots }))
								)
						: readPayablesForCutoff(reader, as_of).pipe(
								Effect.map((snapshots) => ({ heads: snapshots, snapshots }))
							)
					: Effect.succeed({ heads: emptyHeads, snapshots: emptySnapshots }),
				options.parties !== false ? readRelatedParties(reader) : Effect.succeed([]),
				payables && options.integrations !== false
					? reader.query({
							sys_integration: {
								where: { integration: { eq: 'kingdee' } },
								fields: ['id']
							}
						})
					: Effect.succeed(null)
			],
			{ concurrency: 3 }
		);
		const { heads, snapshots } = snapshotResult;
		const relatedKeys = new Set<string>();
		for (const party of relatedParties) {
			relatedKeys.add(`${party.source}:${party.external_code}`);
			relatedKeys.add(`${party.source}:${party.id}`);
		}
		const period = as_of.slice(0, 7);
		const accruals: PayableAccrualSummary[] = heads.flatMap((head) => {
			if (head.shard !== 0 || !head.source || !head.accruals) return [];
			const found = head.accruals
				.filter((item) => item.period <= period)
				.toSorted((a, b) => b.period.localeCompare(a.period))[0];
			return found
				? [
						{
							ledger: head.source.id,
							ledger_name: head.source.name,
							currency: head.currency,
							period: found.period,
							amount: found.amount
						}
					]
				: [];
		});
		if (heads.length > 0 && !completeShards(heads))
			return { heads, rows: null, accruals: [], relatedKeys, incomplete: true };
		if (heads.length > 0 && beforeHistory) return { heads, rows: null, accruals, relatedKeys };
		const covered = [...new Set(heads.flatMap((head) => head.source?.id ?? []))];
		const allCovered =
			heads.length > 0 &&
			integrationPage !== null &&
			integrationPage.sys_integration.rows.every((row) => covered.includes(row.id));
		if (allCovered) {
			const withTx = yield* enrichPayableTransactions(
				reader,
				payablesDetails(snapshots, as_of),
				options.transactions !== false
			);
			const rows = yield* enrichPayablesOrders(reader, withTx, options.purchases !== false);
			return { heads, accruals, relatedKeys, rows };
		}
		const raw = payableAgingDetails(
			yield* readAging(reader, as_of, covered, 'purchasing'),
			as_of,
			snapshots
		);
		const withTx = yield* enrichPayableTransactions(reader, raw, options.transactions !== false);
		const rows = yield* enrichPayablesOrders(reader, withTx, options.purchases !== false);
		return { heads, accruals, relatedKeys, rows };
	});

/** Split supplier payable and prepaid totals by related-party vs third-party per currency. */
export function payablePartySplit(
	suppliers: readonly {
		readonly currency: string;
		readonly related_party: boolean;
		readonly owed: string;
		readonly in_credit: string;
	}[]
) {
	const sum = (values: readonly string[]) =>
		BigDecimal.format(BigDecimal.sumAll(values.map(BigDecimal.fromStringUnsafe)));
	return [...Map.groupBy(suppliers, (row) => row.currency)].map(([currency, rows]) => {
		const related = rows.filter((row) => row.related_party);
		const third = rows.filter((row) => !row.related_party);
		return {
			currency,
			related: {
				payable: sum(related.map((row) => row.owed)),
				prepaid: sum(related.map((row) => row.in_credit))
			},
			third: {
				payable: sum(third.map((row) => row.owed)),
				prepaid: sum(third.map((row) => row.in_credit))
			}
		};
	});
}

/* ── Purchase listing (采购明细) ─────────────────────────────────────────────────────────── */

const purchaseListingHeadRead = {
	source_purchase_orders: {
		fields: ['source', 'period', 'currency', 'observed_at', 'expense_notice'],
		source: { fields: ['name'] }
	}
} as const;

const purchaseListingPeriodRead = (from: PlainDate | null, to: PlainDate | null) =>
	({
		source_purchase_orders: {
			where: {
				...(from || to
					? {
							period: {
								...(from ? { gte: from.slice(0, 7) } : {}),
								...(to ? { lte: to.slice(0, 7) } : {})
							}
						}
					: {})
			},
			fields: ['source', 'period', 'currency', 'observed_at', 'entries'],
			source: { fields: ['name'] },
			limit: 1000
		}
	}) as const;

const localPurchaseOrdersRead = (
	from: PlainDate | null,
	to: PlainDate | null,
	covered: readonly Id<'sys_integration'>[] = [],
	limit = 500
) =>
	({
		orders: {
			where: {
				direction: { eq: 'purchasing' },
				linked: { eq: true },
				archived: { eq: false },
				...(covered.length ? { not: { ledger: { in: covered } } } : {}),
				...(from || to
					? {
							ordered_on: {
								...(from ? { gte: from } : {}),
								...(to ? { lte: to } : {})
							}
						}
					: {})
			},
			fields: [
				'number',
				'ordered_on',
				'currency',
				'ledger',
				'party',
				'contract_remarks',
				'kingdee'
			],
			party: { fields: ['name', 'external_code', 'related_party'] },
			payment_terms: { fields: ['name'] },
			ledger: { fields: ['name'] },
			lines: {
				fields: [
					'product',
					'product_code',
					'product_name',
					'product_spec',
					'unit',
					'quantity',
					'unit_price',
					'tax_rate',
					'net',
					'tax',
					'total',
					'source_entry_id'
				]
			},
			transactions: {
				fields: ['kind', 'reference', 'status', 'issued_on', 'due_on', 'total', 'items']
			},
			order_by: [{ ordered_on: 'desc' }, { number: 'asc' }],
			limit
		},
		products: { fields: ['category', 'spec'], limit }
	}) as const;

export type PurchaseListingRow = {
	readonly key: string;
	readonly order: Id<'orders'> | null;
	readonly ledger: Id<'sys_integration'>;
	readonly ledger_name: string;
	readonly order_number: string;
	readonly ordered_on: PlainDate;
	readonly supplier_id: string | null;
	readonly supplier_name: string;
	readonly related_party: boolean;
	readonly product_category: string | null;
	readonly product_spec: string | null;
	readonly unit: string | null;
	readonly quantity: string;
	readonly currency: string | null;
	readonly base_currency: string;
	readonly unit_price: string | null;
	readonly exchange_rate: string | null;
	readonly amount: string | null;
	readonly amount_base: string | null;
	readonly received_qty: string;
	readonly last_received_on: PlainDate | null;
	readonly unreceived_qty: string;
	readonly invoice_numbers: string | null;
	readonly invoiced_on: PlainDate | null;
	readonly invoiced_qty: string | null;
	readonly invoice_amount: string | null;
	readonly duty: string | null;
	readonly vat_amount: string | null;
	readonly net_amount: string | null;
	readonly settlement: string | null;
	readonly due_on: PlainDate | null;
	readonly paid_amount: string | null;
	readonly paid_on: PlainDate | null;
	readonly unpaid_amount: string | null;
	readonly payment_status: PurchasePaymentStatus | null;
	readonly note: string | null;
};

export type PurchaseListingNotice = {
	readonly ledger: Id<'sys_integration'>;
	readonly ledger_name: string;
	readonly currency: string;
	readonly unattached_rows: number;
	readonly unattached_amount: string;
	readonly before_start_rows: number;
	readonly before_start_amount: string;
};

type PurchasePeriodRow = ReadAnswer<
	ReturnType<typeof purchaseListingPeriodRead>
>['source_purchase_orders']['rows'][number];
type LocalPurchaseOrdersAnswer = ReadAnswer<ReturnType<typeof localPurchaseOrdersRead>>;
type LocalPurchaseOrdersInput = {
	readonly orders: { readonly rows: LocalPurchaseOrdersAnswer['orders']['rows'] };
	readonly products: { readonly rows: LocalPurchaseOrdersAnswer['products']['rows'] };
};
type LocalPurchasePayment = Pick<
	Row<'source_payments'>,
	'order' | 'invoice' | 'amount' | 'settled_on'
>;

/** Map Kingdee period snapshots and local purchasing orders into unified Purchase Listing rows. */
function purchaseListingRows(input: {
	readonly periods: readonly PurchasePeriodRow[];
	readonly local?: LocalPurchaseOrdersInput;
	readonly payments?: readonly LocalPurchasePayment[];
	readonly relatedKeys: ReadonlySet<string>;
	readonly from: PlainDate | null;
	readonly to: PlainDate | null;
}): PurchaseListingRow[] {
	const out: PurchaseListingRow[] = [];
	for (const bucket of input.periods) {
		if (!bucket.source) continue;
		const digits = currencyDigits(bucket.currency);
		for (const entry of bucket.entries) {
			if (input.from && entry.ordered_on < input.from) continue;
			if (input.to && entry.ordered_on > input.to) continue;
			const unreceived = fixedDecimal(
				BigDecimal.subtract(
					BigDecimal.fromStringUnsafe(entry.quantity),
					BigDecimal.fromStringUnsafe(entry.received_qty)
				),
				3
			);
			const unpaid =
				entry.invoice_amount == null || entry.paid_amount == null
					? null
					: fixedDecimal(
							BigDecimal.subtract(
								BigDecimal.fromStringUnsafe(entry.invoice_amount),
								BigDecimal.fromStringUnsafe(entry.paid_amount)
							),
							digits
						);
			out.push({
				key: `${bucket.source.id}:${entry.order_id}:${entry.entry_id}`,
				order: null,
				ledger: bucket.source.id,
				ledger_name: bucket.source.name,
				order_number: entry.order_number,
				ordered_on: entry.ordered_on,
				supplier_id: entry.supplier_id ?? null,
				supplier_name: entry.supplier_name ?? '',
				related_party:
					entry.supplier_id != null &&
					input.relatedKeys.has(`${bucket.source.id}:${entry.supplier_id}`),
				product_category: entry.product_category ?? null,
				product_spec: entry.product_spec ?? null,
				unit: entry.unit ?? null,
				quantity: entry.quantity,
				currency: entry.currency ?? null,
				base_currency: bucket.currency,
				unit_price: entry.unit_price ?? null,
				exchange_rate: entry.exchange_rate ?? null,
				amount: entry.amount ?? null,
				amount_base: entry.amount_base ?? null,
				received_qty: entry.received_qty,
				last_received_on: entry.last_received_on ?? null,
				unreceived_qty: unreceived,
				invoice_numbers: entry.invoice_numbers ?? null,
				invoiced_on: entry.invoiced_on ?? null,
				invoiced_qty: entry.invoiced_qty ?? null,
				invoice_amount: entry.invoice_amount ?? null,
				duty: entry.duty ?? null,
				vat_amount: entry.vat_amount ?? null,
				net_amount: entry.net_amount ?? null,
				settlement: entry.settlement ?? null,
				due_on: entry.due_on ?? null,
				paid_amount: entry.paid_amount ?? null,
				paid_on: entry.paid_on ?? null,
				unpaid_amount: unpaid,
				payment_status: entry.payment_status ?? null,
				note: entry.note ?? null
			});
		}
	}

	if (input.local) {
		const byProduct = new Map(input.local.products.rows.map((p) => [p.id, p]));
		const paidByInvoice = new Map<string, { amount: BigDecimal.BigDecimal; on: PlainDate }>();
		for (const payment of input.payments ?? []) {
			if (!payment.invoice) continue;
			const prior = paidByInvoice.get(payment.invoice);
			paidByInvoice.set(payment.invoice, {
				amount: BigDecimal.sum(
					prior?.amount ?? BigDecimal.fromBigInt(0n),
					BigDecimal.fromStringUnsafe(payment.amount)
				),
				on: prior && prior.on > payment.settled_on ? prior.on : payment.settled_on
			});
		}
		const latestDate = (dates: readonly (PlainDate | null)[]) =>
			dates.reduce<PlainDate | null>((max, d) => (d && (!max || d > max) ? d : max), null);
		for (const order of input.local.orders.rows) {
			const ledgerId = order.ledger?.id;
			if (!ledgerId) continue;
			const digits = currencyDigits(order.currency);
			const issued = order.transactions.filter((tx) => tx.status === 'issued');
			// In Trade Operations, a purchase order's receipt transaction carries kind = 'delivery'.
			const receiptsByLine = new Map<
				string,
				{ on: PlainDate | null; qty: BigDecimal.BigDecimal }[]
			>();
			const invoicesByLine = new Map<
				string,
				{ tx: (typeof issued)[number]; qty: BigDecimal.BigDecimal }[]
			>();
			for (const tx of issued) {
				if (tx.kind === 'delivery') {
					for (const item of tx.items ?? []) {
						if (!item.order_line_id) continue;
						const list = receiptsByLine.get(item.order_line_id);
						const entry = { on: tx.issued_on, qty: BigDecimal.fromStringUnsafe(item.quantity) };
						if (list) list.push(entry);
						else receiptsByLine.set(item.order_line_id, [entry]);
					}
				} else if (tx.kind === 'invoice') {
					const byLine = new Map<string, BigDecimal.BigDecimal>();
					for (const item of tx.items ?? []) {
						if (!item.order_line_id) continue;
						const prior = byLine.get(item.order_line_id);
						const qty = BigDecimal.fromStringUnsafe(item.quantity);
						byLine.set(item.order_line_id, prior ? BigDecimal.sum(prior, qty) : qty);
					}
					for (const [lineId, qty] of byLine) {
						const list = invoicesByLine.get(lineId);
						if (list) list.push({ tx, qty });
						else invoicesByLine.set(lineId, [{ tx, qty }]);
					}
				}
			}
			// Local PO fallback expresses all figures in the order's currency (no ledger base-currency conversion).
			for (const line of order.lines) {
				const product = byProduct.get(line.product);
				const lineReceipts = receiptsByLine.get(line.id) ?? [];
				const receivedQty = BigDecimal.sumAll(lineReceipts.map((r) => r.qty));
				const orderedQty = BigDecimal.fromStringUnsafe(line.quantity);
				const unreceivedQty = BigDecimal.subtract(orderedQty, receivedQty);
				const lineInvoices = invoicesByLine.get(line.id) ?? [];
				const invoicedQty = lineInvoices.length
					? BigDecimal.sumAll(lineInvoices.map((i) => i.qty))
					: null;
				const ratio =
					invoicedQty && !BigDecimal.isZero(orderedQty)
						? BigDecimal.divideUnsafe(invoicedQty, orderedQty)
						: null;
				const netAmount =
					ratio === null
						? null
						: BigDecimal.scale(
								BigDecimal.round(
									BigDecimal.multiply(BigDecimal.fromStringUnsafe(line.net), ratio),
									{
										scale: digits,
										mode: 'half-from-zero'
									}
								),
								digits
							);
				const vatAmount =
					ratio === null
						? null
						: BigDecimal.scale(
								BigDecimal.round(
									BigDecimal.multiply(BigDecimal.fromStringUnsafe(line.tax), ratio),
									{
										scale: digits,
										mode: 'half-from-zero'
									}
								),
								digits
							);
				const invoiceAmount =
					netAmount !== null && vatAmount !== null ? BigDecimal.sum(netAmount, vatAmount) : null;
				let paidTotal = BigDecimal.fromBigInt(0n);
				let statusMin: number | null = null;
				let statusMax: number | null = null;
				const payDates: (PlainDate | null)[] = [];
				for (const { tx, qty } of lineInvoices) {
					const settled = paidByInvoice.get(tx.id);
					const billed = tx.total ? BigDecimal.fromStringUnsafe(tx.total) : null;
					const paid = settled?.amount ?? BigDecimal.fromBigInt(0n);
					if (settled) payDates.push(settled.on);
					const statusCode =
						billed === null || BigDecimal.isZero(billed)
							? null
							: BigDecimal.isZero(paid)
								? 0
								: BigDecimal.isLessThan(paid, billed)
									? 1
									: 2;
					if (statusCode !== null) {
						statusMin = statusMin === null ? statusCode : Math.min(statusMin, statusCode);
						statusMax = statusMax === null ? statusCode : Math.max(statusMax, statusCode);
					}
					if (billed && !BigDecimal.isZero(billed) && !BigDecimal.isZero(orderedQty)) {
						const lineInvoiceAmt = BigDecimal.multiply(
							BigDecimal.fromStringUnsafe(line.total),
							BigDecimal.divideUnsafe(qty, orderedQty)
						);
						paidTotal = BigDecimal.sum(
							paidTotal,
							BigDecimal.divideUnsafe(BigDecimal.multiply(lineInvoiceAmt, paid), billed)
						);
					}
				}
				const paidAmount = lineInvoices.length ? fixedDecimal(paidTotal, digits) : null;
				const unpaidAmount =
					invoiceAmount !== null && paidAmount !== null
						? fixedDecimal(
								BigDecimal.subtract(invoiceAmount, BigDecimal.fromStringUnsafe(paidAmount)),
								digits
							)
						: null;
				const lineQtyStr = fixedDecimal(orderedQty, 3);
				const invoicedQtyStr = invoicedQty ? fixedDecimal(invoicedQty, 3) : null;
				out.push({
					key: `${order.id}:${line.id}`,
					order: order.id,
					ledger: ledgerId,
					ledger_name: order.ledger?.name ?? '',
					order_number: order.number,
					ordered_on: order.ordered_on,
					supplier_id: order.party?.external_code ?? order.party?.id ?? null,
					supplier_name: order.party?.name ?? '',
					related_party: Boolean(order.party?.related_party),
					product_category: product?.category ?? null,
					product_spec: line.product_spec ?? product?.spec ?? null,
					unit: line.unit ?? null,
					quantity: lineQtyStr,
					currency: order.currency,
					base_currency: order.currency,
					unit_price: line.unit_price,
					exchange_rate: null,
					amount: line.total,
					amount_base: line.total,
					received_qty: fixedDecimal(receivedQty, 3),
					last_received_on: latestDate(lineReceipts.map((r) => r.on)),
					unreceived_qty: fixedDecimal(unreceivedQty, 3),
					invoice_numbers: lineInvoices.length
						? lineInvoices.map(({ tx }) => tx.reference).join(', ')
						: null,
					invoiced_on: latestDate(lineInvoices.map(({ tx }) => tx.issued_on)),
					invoiced_qty: invoicedQtyStr,
					invoice_amount: invoiceAmount ? fixedDecimal(invoiceAmount, digits) : null,
					duty: null,
					vat_amount: vatAmount ? fixedDecimal(vatAmount, digits) : null,
					net_amount: netAmount ? fixedDecimal(netAmount, digits) : null,
					settlement: order.payment_terms?.name ?? null,
					due_on: latestDate(lineInvoices.map(({ tx }) => tx.due_on)),
					paid_amount: paidAmount,
					paid_on: latestDate(payDates),
					unpaid_amount: unpaidAmount,
					payment_status: purchasePaymentStatus(
						lineInvoices.length,
						statusMin,
						statusMax,
						invoicedQtyStr,
						lineQtyStr,
						invoiceAmount ? fixedDecimal(invoiceAmount, digits) : null
					),
					note: order.contract_remarks ?? null
				});
			}
		}
	}

	return out.sort(
		(a, b) =>
			b.ordered_on.localeCompare(a.ordered_on) ||
			a.order_number.localeCompare(b.order_number) ||
			a.key.localeCompare(b.key)
	);
}

/** Enrich Kingdee-sourced purchase listing rows with matching local `orders.id` via `orders.kingdee` and `transactions` `by_source_reference`. */
const enrichPurchaseListingOrders = <E>(
	reader: ReportReader<E>,
	rows: readonly PurchaseListingRow[],
	periods: readonly PurchasePeriodRow[]
): Effect.Effect<PurchaseListingRow[], E | ReportRowsChanged> =>
	Effect.gen(function* () {
		const targets = rows.filter((row) => row.order === null);
		if (targets.length === 0) return [...rows];
		const orderIdByKey = new Map<string, string>();
		for (const bucket of periods) {
			if (!bucket.source) continue;
			for (const entry of bucket.entries)
				orderIdByKey.set(`${bucket.source.id}:${entry.order_id}:${entry.entry_id}`, entry.order_id);
		}
		const ledgers = [...new Set(targets.map((row) => row.ledger))];
		let minDate: PlainDate | null = null;
		let maxDate: PlainDate | null = null;
		for (const row of targets) {
			if (!minDate || row.ordered_on < minDate) minDate = row.ordered_on;
			if (!maxDate || row.ordered_on > maxDate) maxDate = row.ordered_on;
		}
		const matchedLocalOrders = yield* readAllPages((after) =>
			Effect.map(
				reader.query({
					orders: {
						where: {
							direction: { eq: 'purchasing' as const },
							linked: { eq: true },
							ledger: { in: ledgers },
							kingdee: { is_null: false },
							...(minDate && maxDate ? { ordered_on: { gte: minDate, lte: maxDate } } : {})
						},
						fields: ['ledger', 'kingdee'],
						limit: 500,
						...(after ? { after } : {})
					}
				}),
				(page) => page.orders
			)
		);
		const byFid = new Map<string, Id<'orders'>>();
		const byRef = new Map<string, Id<'orders'>>();
		for (const order of matchedLocalOrders) {
			if (!order.kingdee) continue;
			if (order.kingdee.fid) byFid.set(`${order.ledger}:${order.kingdee.fid}`, order.id);
			if (order.kingdee.reference)
				byRef.set(`${order.ledger}:${order.kingdee.reference}`, order.id);
		}
		const invoiceRefs = new Set<string>();
		const afterDirect = rows.map((row) => {
			if (row.order !== null) return row;
			const fid = orderIdByKey.get(row.key);
			const found =
				(fid ? byFid.get(`${row.ledger}:${fid}`) : undefined) ??
				byRef.get(`${row.ledger}:${row.order_number}`);
			if (found) return { ...row, order: found };
			if (row.invoice_numbers) {
				for (const part of row.invoice_numbers.split(',')) {
					const ref = part.trim();
					if (ref) invoiceRefs.add(ref);
				}
			}
			return row;
		});
		if (invoiceRefs.size === 0) return afterDirect;
		const txPages = yield* Effect.forEach(
			chunked([...invoiceRefs], 500),
			(batch) =>
				readAllPages((after) =>
					Effect.map(
						reader.query({
							transactions: {
								where: {
									source: { in: ledgers },
									kind: { eq: 'invoice' as const },
									status: { eq: 'issued' as const },
									reference: { in: batch }
								},
								fields: ['source', 'reference', 'order'],
								limit: 1000,
								...(after ? { after } : {})
							}
						}),
						(page) => page.transactions
					)
				),
			{ concurrency: 4 }
		);
		const byInvoiceRef = new Map<string, Id<'orders'>>();
		for (const tx of txPages.flat()) {
			const key = `${tx.source}:${tx.reference}`;
			if (!byInvoiceRef.has(key)) byInvoiceRef.set(key, tx.order);
		}
		if (byInvoiceRef.size === 0) return afterDirect;
		return afterDirect.map((row) => {
			if (row.order !== null || !row.invoice_numbers) return row;
			for (const part of row.invoice_numbers.split(',')) {
				const ref = part.trim();
				const found = ref ? byInvoiceRef.get(`${row.ledger}:${ref}`) : undefined;
				if (found) return { ...row, order: found };
			}
			return row;
		});
	});

/** Read Purchase Listing rows for `[from, to]`, combining Kingdee snapshots with uncovered local POs. */
export const readPurchaseListingAt = <E>(
	reader: ReportReader<E>,
	range: { readonly from: PlainDate | null; readonly to: PlainDate | null },
	options: { readonly sourcePurchaseOrders: boolean; readonly localOrders: boolean }
) =>
	Effect.gen(function* () {
		const emptyHeads: ReadAnswer<typeof purchaseListingHeadRead>['source_purchase_orders']['rows'] =
			[];
		const emptyPeriods: PurchasePeriodRow[] = [];
		const periodReq = purchaseListingPeriodRead(range.from, range.to).source_purchase_orders;
		const [heads, periods, relatedParties] = yield* Effect.all(
			[
				options.sourcePurchaseOrders
					? readAllPages((after) =>
							Effect.map(
								reader.query({
									source_purchase_orders: {
										...purchaseListingHeadRead.source_purchase_orders,
										limit: 500,
										...(after ? { after } : {})
									}
								}),
								(page) => page.source_purchase_orders
							)
						)
					: Effect.succeed(emptyHeads),
				options.sourcePurchaseOrders
					? readAllPages((after) =>
							Effect.map(
								reader.query({
									source_purchase_orders: {
										...periodReq,
										limit: 500,
										...(after ? { after } : {})
									}
								}),
								(page) => page.source_purchase_orders
							)
						)
					: Effect.succeed(emptyPeriods),
				readRelatedParties(reader)
			],
			{ concurrency: 3 }
		);
		const relatedKeys = new Set<string>();
		for (const party of relatedParties) {
			relatedKeys.add(`${party.source}:${party.external_code}`);
			relatedKeys.add(`${party.source}:${party.id}`);
		}
		const covered = [...new Set(heads.flatMap((head) => head.source?.id ?? []))];
		const latestByLedger = new Map<
			Id<'sys_integration'>,
			{
				readonly source: NonNullable<(typeof heads)[number]['source']>;
				readonly observed_at: (typeof heads)[number]['observed_at'];
				readonly currency: (typeof heads)[number]['currency'];
				readonly period: string;
				readonly notice: (typeof heads)[number]['expense_notice'];
			}
		>();
		for (const head of heads) {
			if (!head.source) continue;
			const existing = latestByLedger.get(head.source.id);
			const nextPeriod = !existing || head.period > existing.period ? head.period : existing.period;
			const nextObserved =
				!existing || head.observed_at > existing.observed_at
					? head.observed_at
					: existing.observed_at;
			const nextNotice = head.expense_notice ?? existing?.notice ?? null;
			latestByLedger.set(head.source.id, {
				source: head.source,
				observed_at: nextObserved,
				currency: head.currency,
				period: nextPeriod,
				notice: nextNotice
			});
		}
		const notices: PurchaseListingNotice[] = [...latestByLedger.values()].flatMap((item) =>
			item.notice
				? [
						{
							ledger: item.source.id,
							ledger_name: item.source.name,
							currency: item.currency,
							unattached_rows: item.notice.unattached_rows,
							unattached_amount: item.notice.unattached_amount,
							before_start_rows: item.notice.before_start_rows,
							before_start_amount: item.notice.before_start_amount
						}
					]
				: []
		);
		const localOrderReq = localPurchaseOrdersRead(range.from, range.to, covered, 500).orders;
		const localOrders = options.localOrders
			? yield* readAllPages((after) =>
					Effect.map(
						reader.query({
							orders: { ...localOrderReq, ...(after ? { after } : {}) }
						}),
						(page) => page.orders
					)
				)
			: undefined;
		const localOrderIds = localOrders?.map((order) => order.id) ?? [];
		const localProductIds = localOrders
			? [...new Set(localOrders.flatMap((order) => order.lines.map((line) => line.product)))]
			: [];
		const [localProducts, payments] = yield* Effect.all(
			[
				localProductIds.length > 0
					? Effect.forEach(
							chunked(localProductIds, 500),
							(batch) =>
								readAllPages((after) =>
									Effect.map(
										reader.query({
											products: {
												where: { id: { in: batch } },
												fields: ['category', 'spec'] as const,
												limit: 500,
												...(after ? { after } : {})
											}
										}),
										(page) => page.products
									)
								),
							{ concurrency: 4 }
						).pipe(Effect.map((pages) => pages.flat()))
					: Effect.succeed([]),
				localOrderIds.length > 0
					? Effect.forEach(
							chunked(localOrderIds, 500),
							(batch) =>
								readAllPages((after) =>
									Effect.map(
										reader.query({
											source_payments: {
												where: { order: { in: batch }, active: { eq: true } },
												fields: ['order', 'invoice', 'amount', 'settled_on'] as const,
												limit: 1000,
												...(after ? { after } : {})
											}
										}),
										(page) => page.source_payments
									)
								),
							{ concurrency: 4 }
						).pipe(Effect.map((pages) => pages.flat()))
					: Effect.succeed([])
			],
			{ concurrency: 2 }
		);
		const rawRows = purchaseListingRows({
			periods,
			...(localOrders
				? { local: { orders: { rows: localOrders }, products: { rows: localProducts } } }
				: {}),
			payments,
			relatedKeys,
			from: range.from,
			to: range.to
		});
		const rows = options.localOrders
			? yield* enrichPurchaseListingOrders(reader, rawRows, periods)
			: rawRows;
		return {
			heads: [...latestByLedger.values()],
			notices,
			rows
		};
	});

/** Purchase listing summary totals per base currency (never adding across currencies). */
export function purchaseListingTotals(rows: readonly PurchaseListingRow[]) {
	const sum = (values: readonly (string | null)[]) =>
		BigDecimal.format(
			BigDecimal.sumAll(values.flatMap((v) => (v === null ? [] : [BigDecimal.fromStringUnsafe(v)])))
		);
	return [...Map.groupBy(rows, (row) => row.base_currency)].map(([currency, group]) => ({
		currency,
		lines: group.length,
		quantity: sum(group.map((row) => row.quantity)),
		received_qty: sum(group.map((row) => row.received_qty)),
		unreceived_qty: sum(group.map((row) => row.unreceived_qty)),
		figures: (
			[
				'amount_base',
				'invoice_amount',
				'duty',
				'vat_amount',
				'paid_amount',
				'unpaid_amount'
			] as const
		).map((field) => ({
			field,
			value: sum(group.map((row) => row[field]))
		}))
	}));
}

/** Per-salesperson margin series by cost currency; a total is unknown if any constituent line lacks its consumed-lot cost. Unowned rows are excluded. */
export function marginSeries(
	rows: readonly {
		readonly owner: string | null;
		readonly source_owner?: string | null;
		readonly owner_name: string;
		readonly currency: string;
		readonly cost_currency?: string | null;
		readonly margin?: string | null;
	}[]
) {
	const groups = new Map<
		string,
		{
			currency: string;
			salesperson: string;
			margin: BigDecimal.BigDecimal;
			unknown: boolean;
		}
	>();
	for (const row of rows) {
		const owner = row.owner?.trim();
		const sourceOwner = row.source_owner?.trim();
		const ownerKey = owner ? `owner:${owner}` : sourceOwner ? `source:${sourceOwner}` : null;
		if (ownerKey === null) continue;
		// a margin is in its cost's currency
		const currency = row.cost_currency ?? row.currency;
		const key = `${ownerKey}/${currency}`;
		const group = groups.get(key) ?? {
			currency,
			salesperson: row.owner_name,
			margin: BigDecimal.fromBigInt(0n),
			unknown: false
		};
		if (row.margin == null) group.unknown = true;
		else group.margin = BigDecimal.sum(group.margin, BigDecimal.fromStringUnsafe(row.margin));
		groups.set(key, group);
	}
	return [...groups.values()].map((row) => ({
		currency: row.currency,
		salesperson: row.salesperson,
		margin: row.unknown ? null : BigDecimal.format(row.margin)
	}));
}
