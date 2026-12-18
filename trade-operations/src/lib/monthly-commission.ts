import { PlainDate, type Id, type ReadAnswer, type Row } from '@norbital-ai/fuselage';
import { BigDecimal, DateTime, Effect } from 'effect';
import { cashShare, type CashShare } from './commission-cash.js';
import { currencyDigits, fixedDecimal } from './purchase-listing.js';
import {
	chunked,
	commissionFactFields,
	commissionFloorFields,
	commissionLines,
	readAllPages,
	reportFields,
	reportLayers,
	reportPages,
	ReportRowsChanged,
	type CommissionFact,
	type CommissionFloor,
	type CommissionFloorBook,
	type ReportOrder,
	type ReportReader
} from './reports.js';
import { addDays } from './stock-on-hand.js';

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
	Pick<Row<'source_sales_lines'>, 'external_code' | 'tax_amount'> & {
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
	const paid = new Map<Id<'source_sales_lines'>, { gross: string; parts: Payment[] }>();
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
				fact.net_amount === null ||
				fact.tax_amount === null ||
				fact.currency !== invoice.currency ||
				!BigDecimal.equals(
					BigDecimal.fromStringUnsafe(entry.gross),
					BigDecimal.sum(
						BigDecimal.fromStringUnsafe(fact.net_amount),
						BigDecimal.fromStringUnsafe(fact.tax_amount)
					)
				)
			)
				return null;
			if (payment.kind !== 'refund' && !paidInTime(payment, fact.business_on)) continue;
			const line = paid.get(fact.id) ?? { gross: entry.gross, parts: [] };
			line.parts.push({ ...payment, amount: entry.amount });
			paid.set(fact.id, line);
		}
	}
	return new Map(
		[...paid].flatMap(([id, { gross, parts }]): [Id<'source_sales_lines'>, CashShare][] => {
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
) => {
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
	return Effect.forEach(
		latest === null || groups.length === 0
			? []
			: chunked(products, 500).map((batch) => ({ batch, latest })),
		({ batch, latest }) =>
			readAllPages((after) =>
				Effect.map(
					reader.query({
						pricing_floors: {
							where: {
								product: { in: batch },
								currency: { in: currencies },
								group_code: { in: groups },
								effective_on: { lte: latest }
							},
							fields: commissionFloorFields,
							limit: Math.max(pageLimit, 1),
							...(after ? { after } : {})
						}
					}),
					(page) => page.pricing_floors
				)
			),
		{ concurrency: 4 }
	).pipe(Effect.map((batches): readonly CommissionFloor[] => batches.flat()));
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

/**
 * What a month's table starts from: the money matched in it, and what tells that anything behind the amounts changed.
 * A receipt can arrive one read before its invoice lines, and a corrected floor changes a month without another receipt.
 * `own` reads that money through the `commission` output: only what the reader's own commission is counted from.
 */
export const commissionRead = (
	period: PlainDate,
	commercial: boolean,
	limit = 200,
	own = false
) => {
	const order = {
		is: { direction: { eq: 'sales' as const }, linked: { eq: true } }
	};
	const through = PlainDate.unsafe(
		DateTime.formatIsoDateUtc(DateTime.endOf(DateTime.makeUnsafe(period), 'month'))
	);
	return {
		orders: { where: order.is, aggregate: { count: true, max: ['updated_at'] as const } },
		pricing_floors: { aggregate: { count: true, max: ['updated_at'] as const } },
		source_sales_lines: {
			...(commercial ? { output: 'commercial' as const } : {}),
			where: { active: { eq: true }, kind: { eq: 'invoice' as const }, order },
			aggregate: { count: true, max: ['updated_at'] as const }
		},
		commission_rules: { fields: ['currency', 'effective_on'] as const, limit },
		sys_user: { output: 'directory' as const, fields: ['name'] as const, limit },
		warehouses: { fields: ['group_code'] as const, limit },
		source_payments: {
			...(own ? { output: 'commission' as const } : {}),
			where: {
				active: { eq: true },
				kind: { in: ['receipt', 'refund'] as const },
				invoice: { is_null: false },
				settled_on: { gte: period, lte: through },
				order
			},
			fields: ['invoice', 'updated_at'] as const,
			limit
		}
	} as const;
};
type CommissionRead = ReturnType<typeof commissionRead>;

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
		const [invoices, payments] = yield* Effect.all(
			[
				Effect.forEach(
					chunked(ids, 500),
					(batch) =>
						readAllPages((after) =>
							Effect.map(
								reader.query({
									transactions: {
										where: {
											id: { in: batch },
											kind: { eq: 'invoice' as const },
											status: { eq: 'issued' as const }
										},
										fields: invoiceFields,
										limit,
										...(after ? { after } : {})
									}
								}),
								(page) => page.transactions
							)
						),
					{ concurrency: 4 }
				),
				Effect.forEach(
					chunked(ids, 500),
					(batch) =>
						readAllPages((after) =>
							Effect.map(
								reader.query({
									source_payments: {
										where: {
											active: { eq: true },
											kind: { in: ['receipt', 'refund'] as const },
											invoice: { in: batch }
										},
										fields: paymentFields,
										limit,
										...(after ? { after } : {})
									}
								}),
								(page) => page.source_payments
							)
						),
					{ concurrency: 4 }
				)
			],
			{ concurrency: 2 }
		).pipe(Effect.map(([a, b]) => [a.flat(), b.flat()] as const));
		const facts = (yield* Effect.forEach(
			chunked([...new Set(invoices.map((invoice) => invoice.order))], 500),
			(batch) =>
				readAllPages((after) =>
					Effect.map(
						reader.query({
							source_sales_lines: {
								...(commercial ? { output: 'commercial' as const } : {}),
								where: {
									active: { eq: true },
									kind: { eq: 'invoice' as const },
									order: { in: batch }
								},
								fields: commissionFactFields,
								order: { fields: [...reportFields, 'kingdee'] as const, ...reportLayers },
								limit,
								...(after ? { after } : {})
							}
						}),
						(page) => page.source_sales_lines
					)
				),
			{ concurrency: 4 }
		)).flat();
		const orders = new Map(facts.flatMap(({ order }) => (order ? [[order.id, order]] : [])));
		const rows = commissionRows({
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
		});
		return rows ?? (yield* new ReportRowsChanged());
	});
