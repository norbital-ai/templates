// What was sold or bought in a period, added up by the database: by party, model, person or over time. Orders are
// counted from the orders here, goods and invoices from Kingdee's own documents, and both sides are asked alike.
import {
	Decimal,
	type Id,
	type PlainDate,
	type ReadAnswer,
	type ReadRequest,
	type ReadRequestBase,
	type Row
} from '@norbital-ai/fuselage';
import type { PageContext } from '@norbital-ai/fuselage/page';
import { BigDecimal, Effect, Schema } from 'effect';
import type { Period } from '../period.js';
import { currencyDigits } from '../purchase-listing.js';
import { displayUnit, qtyToDisplay } from '../unit-display.js';
import type { ReportReader } from './reader.js';
import { decimal } from './trade-line.js';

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

/** Of a party the workspace marks related: the database follows the party, so nothing is read first. */
const related = { party: { is: { related_party: { eq: true } } } };
const partiesWhere = ({ parties }: TradeScope) =>
	parties === null ? {} : parties === 'related' ? related : { not: related };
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

/** One row of a report: a party, a model, a person or a date, in one currency and unit. */
type Currency = Row<'orders'>['currency'];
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
const inCurrency = (value: BigDecimal.BigDecimal, currency: string) =>
	Decimal.text(value, currencyDigits(currency));
/** One question to the database, asked live by a page or once by a test, and what its answer says. */
const question = <const R extends ReadRequestBase, A>(
	request: (scope: TradeScope) => ReadRequest<R>,
	says: (answer: ReadAnswer<R>) => A
) => ({
	live: (ctx: PageContext, scope: TradeScope) => {
		const asked = ctx.query(request(scope));
		return {
			get current() {
				return asked.current === undefined ? null : says(asked.current);
			},
			get error() {
				return asked.error;
			}
		};
	},
	read: <E>(reader: ReportReader<E>, scope: TradeScope) =>
		Effect.map(reader.query(request(scope)), says)
});
type Sums = {
	readonly quantity?: string | null;
	readonly net?: string | null;
	readonly cost?: string | null;
	readonly margin?: string | null;
};
const money = ['quantity', 'net', 'cost', 'margin'] as const;
const group = (
	key: string | null | undefined,
	name: string | null | undefined,
	of: {
		readonly currency: Currency;
		readonly unit: string | null;
		readonly cost_currency?: Currency | null;
		readonly party?: Id<'parties'> | null;
		readonly product?: Id<'products'> | null;
	},
	sum: Sums | undefined,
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
/** How many orders stand behind each key of a currency. */
const counted = <K extends { readonly currency: string }>(
	rows: readonly { readonly key: K; readonly count: number }[],
	of: (key: K) => string | null
) => {
	const counts = new Map(rows.map(({ key, count }) => [`${of(key)}:${key.currency}`, count]));
	return (key: string | null | undefined, currency: string) =>
		counts.get(`${key ?? null}:${currency}`) ?? null;
};
const within = (scope: TradeScope) => ({ order: { is: ordersWhere(scope) } });

const ofOrders = {
	party: question(
		(scope) => ({
			orders: { where: ordersWhere(scope), aggregate: { by: ['party', 'currency'] } },
			order_lines: {
				where: within(scope),
				aggregate: {
					by: ['order.party', 'currency', 'unit'],
					sum: ['quantity', 'net'],
					max: ['order.party_name']
				}
			}
		}),
		({ orders, order_lines }) => {
			const count = counted(orders.rows, (key) => key.party);
			return order_lines.rows.map(({ key, sum, max }) =>
				group(
					key['order.party'],
					max?.['order.party_name'],
					{ ...key, party: key['order.party'] },
					sum,
					count(key['order.party'], key.currency)
				)
			);
		}
	),
	model: question(
		(scope) => ({
			order_lines: {
				where: within(scope),
				aggregate: {
					by: ['product', 'currency', 'unit'],
					sum: ['quantity', 'net'],
					max: ['product_spec', 'product_name']
				}
			}
		}),
		({ order_lines }) =>
			order_lines.rows.map(({ key, sum, max }) =>
				group(key.product, max?.product_spec || max?.product_name, key, sum)
			)
	),
	staff: question(
		(scope) => ({
			orders: { where: ordersWhere(scope), aggregate: { by: ['owner_name', 'currency'] } },
			order_lines: {
				where: within(scope),
				aggregate: { by: ['order.owner_name', 'currency', 'unit'], sum: ['quantity', 'net'] }
			}
		}),
		({ orders, order_lines }) => {
			const count = counted(orders.rows, (key) => key.owner_name);
			return order_lines.rows.map(({ key, sum }) =>
				group(
					key['order.owner_name'],
					key['order.owner_name'],
					key,
					sum,
					count(key['order.owner_name'], key.currency)
				)
			);
		}
	),
	// every day is counted by month: by the day, years of it would run past what one read answers
	date: question(
		(scope) => ({
			orders: {
				where: ordersWhere(scope),
				aggregate: {
					by: [
						scope.from === null
							? ({ month: 'ordered_on' } as const)
							: ({ day: 'ordered_on' } as const),
						'currency'
					]
				}
			},
			order_lines: {
				where: within(scope),
				aggregate: {
					by: [
						scope.from === null
							? ({ month: 'order.ordered_on' } as const)
							: ({ day: 'order.ordered_on' } as const),
						'currency',
						'unit'
					],
					sum: ['quantity', 'net']
				}
			}
		}),
		({ orders, order_lines }) => {
			const count = counted(orders.rows, (key) => key.ordered_on);
			return order_lines.rows.map(({ key, sum }) =>
				group(
					key['order.ordered_on'],
					key['order.ordered_on'],
					key,
					sum,
					count(key['order.ordered_on'], key.currency)
				)
			);
		}
	)
};
const perLine = { by: ['currency', 'unit'], sum: money, max: ['cost_currency'] } as const;
const costed = <K extends object>(
	key: K,
	max: { readonly cost_currency?: Currency | null } | undefined
) => ({ ...key, cost_currency: max?.cost_currency ?? null });
const ofLines = {
	party: question(
		(scope) => ({
			trade_lines: {
				where: linesWhere(scope),
				aggregate: {
					by: ['party', ...perLine.by],
					sum: money,
					max: ['party.name', ...perLine.max]
				}
			}
		}),
		({ trade_lines }) =>
			trade_lines.rows.map(({ key, sum, max }) =>
				group(key.party, max?.['party.name'], costed(key, max), sum)
			)
	),
	model: question(
		(scope) => ({
			trade_lines: {
				where: linesWhere(scope),
				aggregate: {
					by: ['product', ...perLine.by],
					sum: money,
					max: ['product.spec', 'product.name', ...perLine.max]
				}
			}
		}),
		({ trade_lines }) =>
			trade_lines.rows.map(({ key, sum, max }) =>
				group(key.product, max?.['product.spec'] || max?.['product.name'], costed(key, max), sum)
			)
	),
	staff: question(
		(scope) => ({
			trade_lines: {
				where: linesWhere(scope),
				aggregate: { by: ['order.owner_name', ...perLine.by], sum: money, max: perLine.max }
			}
		}),
		({ trade_lines }) =>
			trade_lines.rows.map(({ key, sum, max }) =>
				group(key['order.owner_name'], key['order.owner_name'], costed(key, max), sum)
			)
	),
	date: question(
		(scope) => ({
			trade_lines: {
				where: linesWhere(scope),
				aggregate: {
					by: [
						scope.from === null ? ({ month: 'dated_on' } as const) : ({ day: 'dated_on' } as const),
						...perLine.by
					],
					sum: money,
					max: perLine.max
				}
			}
		}),
		({ trade_lines }) =>
			trade_lines.rows.map(({ key, sum, max }) =>
				group(key.dated_on, key.dated_on, costed(key, max), sum)
			)
	)
};

/** The ways a report is counted, and the lines behind it. */
export const tradeViews = ['party', 'model', 'staff', 'date', 'lines'] as const;
export const TradeView = Schema.Literals(tradeViews);
export type TradeBy = Exclude<(typeof tradeViews)[number], 'lines'>;
/** The question that counts a period one way. */
export const tradeGroups = ({ basis }: TradeScope, by: TradeBy) =>
	basis === 'order' ? ofOrders[by] : ofLines[by];
/**
 * What is left unpaid on the invoices of a period's orders, as their accounts stand now, by the currency the orders are
 * in. The accounts are kept in the ledger's own.
 */
export const unpaidOfOrders = question(
	(scope) => ({
		account_entries: {
			where: { direction: { eq: scope.direction }, kind: { eq: 'invoice' }, ...within(scope) },
			aggregate: { by: ['order.currency', 'currency'], sum: ['remaining'] }
		}
	}),
	({ account_entries }) =>
		new Map<string, { readonly currency: string; readonly amount: string }>(
			account_entries.rows.flatMap(({ key: { currency, ...of }, sum }) =>
				of['order.currency']
					? [
							[
								of['order.currency'],
								{ currency, amount: inCurrency(decimal(sum?.remaining), currency) }
							] as const
						]
					: []
			)
		)
);
/** How many lines Kingdee has not costed yet: the margin leaves them out. */
export const linesWithoutCost = question(
	(scope) => ({
		trade_lines: {
			where: { ...linesWhere(scope), cost: { is_null: true } },
			aggregate: { count: true }
		}
	}),
	({ trade_lines }) => trade_lines.count ?? 0
);

/** A share in percent, to one decimal; `null` of nothing. */
const percent = (part: BigDecimal.BigDecimal, whole: BigDecimal.BigDecimal) =>
	BigDecimal.isPositive(whole)
		? Decimal.text(
				BigDecimal.divideUnsafe(BigDecimal.multiply(part, BigDecimal.fromBigInt(100n)), whole),
				1
			)
		: null;
const added = (
	rows: readonly TradeGroup[],
	field: (typeof money)[number],
	digits: number
): string | null =>
	rows.some((row) => row[field] !== null)
		? Decimal.text(BigDecimal.sumAll(rows.map((row) => decimal(row[field]))), digits)
		: null;
/** Some rows as one: its sums, how many orders they are, and what the goods left over their cost, in percent. */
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
		margin_rate:
			margin === null
				? null
				: percent(decimal(margin), BigDecimal.sum(decimal(cost), decimal(margin)))
	};
};
const inUnits = (rows: readonly TradeGroup[], locale: string) =>
	[...Map.groupBy(rows, ({ unit }) => unit ?? '')].map(([unit, held]) => ({
		unit: displayUnit(unit, locale) || unit,
		quantity: qtyToDisplay(added(held, 'quantity', 3), unit)
	}));

/** What a period comes to, a currency at a time, the largest first: amounts are never added across currencies. */
export const tradeTotals = (days: readonly TradeGroup[], locale: string) =>
	[...Map.groupBy(days, ({ currency }) => currency)]
		.map(([currency, rows]) => {
			// an order of two units is on two rows of its day
			const orders = [...Map.groupBy(rows, ({ key }) => key).values()].map(([first]) => first);
			return {
				currency,
				...sumOf(rows, currency),
				orders: orders.some((row) => row?.orders != null)
					? orders.reduce((sum, row) => sum + (row?.orders ?? 0), 0)
					: null,
				quantity: inUnits(rows, locale)
			};
		})
		.toSorted((a, b) => BigDecimal.Order(decimal(b.net), decimal(a.net)));

/** Over a year or every day, the dates go by month. */
export const byMonth = (step: Period['step']) => step === 'year' || step === 'all';
/** The rows as a page shows them: dates by month where they go so, in the unit people read, with each one's share. */
export const shownGroups = (
	rows: readonly TradeGroup[],
	by: TradeBy,
	step: Period['step'],
	locale: string
) => {
	const whole = new Map(
		[...Map.groupBy(rows, ({ currency }) => currency)].map(([currency, held]) => [
			currency,
			BigDecimal.sumAll(held.map(({ net }) => decimal(net)))
		])
	);
	const named = rows.map((row) =>
		by === 'date' && byMonth(step)
			? { ...row, key: `${row.key.slice(0, 7)}-01`, name: `${row.key.slice(0, 7)}-01` }
			: row
	);
	return [...Map.groupBy(named, ({ key, currency, unit }) => JSON.stringify([key, currency, unit]))]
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
					share: percent(decimal(sums.net), whole.get(currency) ?? decimal(null))
				}
			];
		})
		.sort((a, b) =>
			by === 'date'
				? a.key.localeCompare(b.key) || a.currency.localeCompare(b.currency)
				: BigDecimal.Order(decimal(b.net), decimal(a.net)) || a.name.localeCompare(b.name)
		);
};
export type ShownGroup = ReturnType<typeof shownGroups>[number];
