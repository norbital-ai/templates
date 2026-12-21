import { PlainDate, type Id, type ReadAnswer, type Row } from '@norbital-ai/fuselage';
import { BigDecimal, DateTime, Effect } from 'effect';
import { cashShare, type CashShare } from './commission-cash.js';
import { floorFields } from './commercial.js';
import { currencyDigits, fixedDecimal } from './purchase-listing.js';
import {
	commissionFactFields,
	commissionLines,
	reportFields,
	reportLayers,
	type CommissionFact,
	type CommissionFloor,
	type CommissionFloorBook,
	type ReportOrder
} from './reports/commission.js';
import { readNamed, reportPages, ReportRowsChanged, type ReportReader } from './reports/reader.js';
import { addDays } from './quantities.js';

/** Commission is paid only on money that arrives within this many days of its invoice; later money earns nothing. */
export const PAID_WITHIN_DAYS = 30;

type PlanDate = Pick<Row<'commission_rules'>, 'currency' | 'effective_on'>;
// A retired rule still establishes the beginning of the plan. A gap or an unknown currency
// must never become an exclusion. Never apply a new rate to an already linked order.
export function commissionStarts(rules: readonly PlanDate[]) {
	const first = new Map<string, string>();
	for (const r of rules) {
		const current = first.get(r.currency);
		if (current === undefined || r.effective_on < current) first.set(r.currency, r.effective_on);
	}
	return first;
}
export function beforeCommissionPlan(
	order: Pick<ReportOrder, 'commission' | 'currency' | 'ordered_on'>,
	starts: ReadonlyMap<string, string> | undefined
) {
	const first = starts?.get(order.currency);
	return !order.commission && first !== undefined && order.ordered_on < first;
}
const invoiceFields = ['order', 'erp_id', 'currency'] as const;
const paymentFields = [
	'order',
	'invoice',
	'allocations',
	'kind',
	'amount',
	'settled_on',
	'received_on',
	'active'
] as const;
type Invoice = Pick<Row<'transactions'>, 'id' | (typeof invoiceFields)[number]>;
type Payment = Pick<Row<'source_payments'>, 'id' | (typeof paymentFields)[number]>;
type Fact = Omit<CommissionFact, 'order'> &
	Pick<Row<'trade_lines'>, 'external_code' | 'tax'> & {
		readonly order: ReportOrder | null;
	};

/** The money came in time: by the day it arrived, not the day it was matched to the invoice. */
export const paidInTime = (
	payment: Pick<Payment, 'settled_on' | 'received_on'>,
	issued_on: PlainDate
): boolean => (payment.received_on ?? payment.settled_on) <= addDays(issued_on, PAID_WITHIN_DAYS);

/**
 * What each invoice line earned in a month: its share of the money that came in time, counted in the month Kingdee
 * matched it. A refund takes its share back whenever it happens. `null` when the rows read do not yet fit together.
 */
function lineShares(
	month: string,
	invoices: readonly Invoice[],
	payments: readonly Payment[],
	facts: readonly Fact[]
) {
	const issued = new Map(invoices.map((invoice) => [invoice.id, invoice]));
	const byLine = new Map(facts.map((fact) => [`${fact.order?.id}:${fact.external_code}`, fact]));
	const paid = new Map<Id<'trade_lines'>, { gross: string; parts: Payment[] }>();
	for (const payment of payments) {
		const invoice = payment.invoice && issued.get(payment.invoice);
		if (!invoice || payment.settled_on.slice(0, 7) > month) continue;
		if (invoice.order !== payment.order || !payment.allocations?.length) return null;
		const allocated = BigDecimal.sumAll(
			payment.allocations.map((entry) => BigDecimal.fromStringUnsafe(entry.amount))
		);
		if (!BigDecimal.equals(allocated, BigDecimal.fromStringUnsafe(payment.amount))) return null;
		const bill = invoice.erp_id.split(':').slice(0, 2).join(':');
		for (const entry of payment.allocations) {
			const fact = byLine.get(`${invoice.order}:${entry.line}`);
			if (
				!fact ||
				!entry.line.startsWith(`${bill}:`) ||
				fact.net === null ||
				fact.tax === null ||
				fact.currency !== invoice.currency ||
				!BigDecimal.equals(
					BigDecimal.fromStringUnsafe(entry.gross),
					BigDecimal.sum(
						BigDecimal.fromStringUnsafe(fact.net),
						BigDecimal.fromStringUnsafe(fact.tax)
					)
				)
			)
				return null;
			if (payment.kind !== 'refund' && !paidInTime(payment, fact.dated_on)) continue;
			const line = paid.get(fact.id) ?? { gross: entry.gross, parts: [] };
			line.parts.push({ ...payment, amount: entry.amount });
			paid.set(fact.id, line);
		}
	}
	return new Map(
		[...paid].flatMap(([id, { gross, parts }]): [Id<'trade_lines'>, CashShare][] => {
			const share = cashShare(gross, parts, month);
			return share ? [[id, share]] : [];
		})
	);
}

/** One salesperson's commission for the month, in one currency. */
export type CommissionRow = {
	readonly $id: string;
	readonly owner_name: string;
	readonly currency: string;
	/** Invoices that earned something, or gave something back, this month. */
	readonly invoices: number;
	readonly amount: string;
	/** Invoice lines left out of the amount: no rule, floor or verified salesperson to calculate them with. */
	readonly unresolved: number;
};

export function commissionRows(input: {
	readonly period: PlainDate;
	readonly invoices: readonly Invoice[];
	readonly payments: readonly Payment[];
	readonly facts: readonly Fact[];
	readonly users: readonly Pick<Row<'sys_user'>, 'id' | 'name'>[];
	readonly book: CommissionFloorBook;
}): readonly CommissionRow[] | null {
	const earns = ({ order }: Fact) => {
		const kingdee = order?.kingdee;
		return Boolean(
			order?.direction === 'sales' &&
			order.linked &&
			kingdee?.fid &&
			kingdee.status !== 'void' &&
			!beforeCommissionPlan(order, input.book.planStarts)
		);
	};
	const { true: facts = [], false: outside = [] } = Object.groupBy(input.facts, (fact) =>
		earns(fact) ? 'true' : 'false'
	);
	// an invoice whose lines have not arrived stays in, so its money is missed rather than passed over
	const left = new Set<string>(outside.flatMap(({ order }) => order?.id ?? []));
	const shares = lineShares(
		input.period.slice(0, 7),
		input.invoices.filter((invoice) => !left.has(invoice.order)),
		input.payments,
		facts
	);
	if (shares === null) return null;
	const names = new Map(input.users.map((user) => [user.id, user.name]));
	const people = new Map<
		string,
		{
			owner: Id<'sys_user'>;
			currency: string;
			invoices: Set<string>;
			total: BigDecimal.BigDecimal;
			unresolved: number;
		}
	>();
	for (const { order, ...fact } of facts) {
		const cash = shares.get(fact.id);
		if (!order || !cash) continue;
		const key = JSON.stringify([order.owner, order.currency]);
		const person = people.get(key) ?? {
			owner: order.owner,
			currency: order.currency,
			invoices: new Set<string>(),
			total: BigDecimal.fromBigInt(0n),
			unresolved: 0
		};
		people.set(key, person);
		person.invoices.add(`${order.id}:${fact.reference}`);
		for (const line of commissionLines(order, [{ ...fact, order: order.id, cash }], input.book)) {
			if (line.amount === null) person.unresolved += 1;
			else person.total = BigDecimal.sum(person.total, line.amount);
		}
	}
	return [...people]
		.map(([$id, { owner, currency, invoices, total, unresolved }]) => ({
			$id,
			owner_name: names.get(owner) ?? '—',
			currency,
			invoices: invoices.size,
			amount: fixedDecimal(total, currencyDigits(currency)),
			unresolved
		}))
		.sort(
			(a, b) => a.owner_name.localeCompare(b.owner_name) || a.currency.localeCompare(b.currency)
		);
}

const orderFloors = <E>(
	reader: ReportReader<E>,
	orders: readonly ReportOrder[],
	warehouses: CommissionFloorBook['warehouses'],
	pageLimit: number
): Effect.Effect<readonly CommissionFloor[], E | ReportRowsChanged> => {
	const products = [
		...new Set(orders.flatMap((order) => order.lines.flatMap((line) => line.product ?? [])))
	];
	const currencies = [...new Set(orders.map((order) => order.currency))];
	const groups = [
		...new Set(
			orders.flatMap(
				(order) =>
					warehouses.find((warehouse) => warehouse.id === order.warehouse)?.group_code ?? []
			)
		)
	];
	const latest = orders
		.map((order) => order.ordered_on)
		.reduce<Row<'orders'>['ordered_on'] | null>(
			(on, next) => (on === null || next > on ? next : on),
			null
		);
	if (latest === null || groups.length === 0) return Effect.succeed([]);
	return readNamed(products, (batch, page) =>
		Effect.map(
			reader.query({
				pricing_floors: {
					where: {
						product: { in: batch },
						currency: { in: currencies },
						group_code: { in: groups },
						effective_on: { lte: latest }
					},
					fields: floorFields,
					limit: Math.max(pageLimit, 1),
					...page
				}
			}),
			(answer) => answer.pricing_floors
		)
	);
};
const readPlanStarts = <E>(
	reader: ReportReader<E>,
	request: CommissionRead['commission_rules'],
	first: ReadAnswer<CommissionRead>['commission_rules']
) =>
	reportPages(
		first,
		(after) =>
			Effect.map(
				reader.query({ commission_rules: { ...request, after } }),
				(p) => p.commission_rules
			),
		() => Effect.map(reader.query({ commission_rules: request }), (p) => p.commission_rules)
	).pipe(Effect.map(commissionStarts));

/** The first day of `on`'s month. */
export const monthOf = (on: string): PlainDate => PlainDate.unsafe(on.slice(0, 7) + '-01');

/** How many rows a read matches, and their latest change. */
const changeMarks = { count: true, max: ['updated_at'] as const } as const;
/**
 * What a month's table starts from: the money matched in it, the orders it is for, the book it is counted with, and
 * what tells that a floor was corrected, which changes a month without another receipt. Small enough to watch. `limit`
 * is every read's page, an invoice line's with its order and that order's lines.
 */
export const commissionRead = (period: PlainDate, limit = 500) => {
	const through = PlainDate.unsafe(
		DateTime.formatIsoDateUtc(DateTime.endOf(DateTime.makeUnsafe(period), 'month'))
	);
	return {
		pricing_floors: { aggregate: changeMarks },
		commission_rules: { fields: ['currency', 'effective_on'] as const, limit },
		sys_user: { output: 'directory' as const, fields: ['name'] as const, limit },
		warehouses: { fields: ['group_code'] as const, limit },
		source_payments: {
			where: {
				active: { eq: true },
				kind: { in: ['receipt', 'refund'] as const },
				invoice: { is_null: false },
				settled_on: { gte: period, lte: through },
				order: { is: { direction: { eq: 'sales' as const }, linked: { eq: true } } }
			},
			fields: ['invoice', 'updated_at'] as const,
			// an order changed since (its status, its rule, its owner) changes what its money earned
			order: { fields: ['updated_at'] as const },
			limit
		}
	} as const;
};
type CommissionRead = ReturnType<typeof commissionRead>;

const issuedInvoices = (ids: readonly Id<'transactions'>[]) => ({
	id: { in: ids },
	kind: { eq: 'invoice' as const },
	status: { eq: 'issued' as const }
});
const invoicePayments = (ids: readonly Id<'transactions'>[]) => ({
	active: { eq: true },
	kind: { in: ['receipt', 'refund'] as const },
	invoice: { in: ids }
});
const invoiceLines = (orders: readonly Id<'orders'>[]) => ({
	direction: { eq: 'sales' as const },
	kind: { eq: 'invoice' as const },
	order: { in: orders }
});
/**
 * What tells that the invoices, their payments and the invoice lines of their orders changed since a month was worked
 * out: how many there are and their latest change. A receipt can arrive one read before its invoice lines.
 */
export const commissionChangesRead = (
	invoices: readonly Id<'transactions'>[],
	orders: readonly Id<'orders'>[],
	commercial: boolean
) =>
	({
		transactions: { where: issuedInvoices(invoices), aggregate: changeMarks },
		source_payments: { where: invoicePayments(invoices), aggregate: changeMarks },
		trade_lines: {
			...(commercial ? { output: 'commercial' as const } : {}),
			where: invoiceLines(orders),
			aggregate: changeMarks
		}
	}) as const;
type CommissionChangesRead = ReturnType<typeof commissionChangesRead>;
/** A month's table, and what it was worked out from. */
export type CommissionBook = {
	/** `null` while what was read does not yet fit together. */
	readonly rows: readonly CommissionRow[] | null;
	readonly changes: CommissionChangesRead;
	/** `commissionMark` of `changes` as it stood. */
	readonly mark: string;
};
type Mark = { readonly count?: number; readonly max?: { readonly updated_at?: string | null } };
const marked = (marks: readonly Mark[]) =>
	JSON.stringify(marks.map(({ count, max }) => [count ?? 0, max?.updated_at ?? null]));
const markOf = (rows: readonly { readonly updated_at: string }[]): Mark => ({
	count: rows.length,
	max: {
		updated_at: rows.reduce<string | null>(
			(latest, { updated_at }) => (latest === null || updated_at > latest ? updated_at : latest),
			null
		)
	}
});
/** The changes read's answer as a month's table keeps its own: equal while nothing behind the table changed. */
export const commissionMark = (answer: ReadAnswer<CommissionChangesRead>) =>
	marked([answer.transactions, answer.source_payments, answer.trade_lines]);

/** A month's commission for everyone the reader may see, from its first read. */
export const readCommission = <E>(
	reader: ReportReader<E>,
	request: CommissionRead,
	first: ReadAnswer<CommissionRead>,
	period: PlainDate,
	commercial: boolean
) =>
	Effect.gen(function* () {
		const limit = request.source_payments.limit;
		const [planStarts, users, warehouses, matched] = yield* Effect.all(
			[
				readPlanStarts(reader, request.commission_rules, first.commission_rules),
				reportPages(
					first.sys_user,
					(after) =>
						Effect.map(
							reader.query({ sys_user: { ...request.sys_user, after } }),
							(page) => page.sys_user
						),
					() => Effect.map(reader.query({ sys_user: request.sys_user }), (page) => page.sys_user)
				),
				reportPages(
					first.warehouses,
					(after) =>
						Effect.map(
							reader.query({ warehouses: { ...request.warehouses, after } }),
							(page) => page.warehouses
						),
					() =>
						Effect.map(reader.query({ warehouses: request.warehouses }), (page) => page.warehouses)
				),
				reportPages(
					first.source_payments,
					(after) =>
						Effect.map(
							reader.query({ source_payments: { ...request.source_payments, after } }),
							(page) => page.source_payments
						),
					() =>
						Effect.map(
							reader.query({ source_payments: request.source_payments }),
							(page) => page.source_payments
						)
				)
			],
			{ concurrency: 4 }
		);
		const ids = [...new Set(matched.flatMap((payment) => payment.invoice ?? []))];
		// an invoice's lines are read by the order its money is for, beside the invoice: what does not fit is left out
		const owing = [...new Set(matched.flatMap((payment) => payment.order?.id ?? []))];
		const [invoices, payments, facts] = yield* Effect.all(
			[
				readNamed(ids, (batch, page) =>
					Effect.map(
						reader.query({
							transactions: {
								where: issuedInvoices(batch),
								fields: [...invoiceFields, 'updated_at'],
								limit,
								...page
							}
						}),
						(answer) => answer.transactions
					)
				),
				readNamed(ids, (batch, page) =>
					Effect.map(
						reader.query({
							source_payments: {
								where: invoicePayments(batch),
								fields: [...paymentFields, 'updated_at'],
								limit,
								...page
							}
						}),
						(answer) => answer.source_payments
					)
				),
				readNamed(owing, (batch, page) =>
					Effect.map(
						reader.query({
							trade_lines: {
								...(commercial ? { output: 'commercial' as const } : {}),
								where: invoiceLines(batch),
								fields: [...commissionFactFields, 'updated_at'],
								order: { fields: [...reportFields, 'kingdee'] as const, ...reportLayers },
								limit,
								...page
							}
						}),
						(answer) => answer.trade_lines
					)
				)
			],
			{ concurrency: 3 }
		);
		const orders = new Map(facts.flatMap(({ order }) => (order ? [[order.id, order]] : [])));
		const book: CommissionBook = {
			rows: commissionRows({
				period,
				invoices,
				payments,
				facts,
				users,
				book: {
					planStarts,
					warehouses,
					floors: yield* orderFloors(reader, [...orders.values()], warehouses, limit)
				}
			}),
			changes: commissionChangesRead(ids, owing, commercial),
			mark: marked([markOf(invoices), markOf(payments), markOf(facts)])
		};
		return book;
	});
