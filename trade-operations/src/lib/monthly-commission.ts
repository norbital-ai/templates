import { BigDecimal, Effect } from 'effect';
import {
	commissionCalculation,
	commissionFactFields,
	commissionFloorFields,
	reportFields,
	reportLayers,
	reportPages,
	type ReportReader,
	type CommissionFact,
	type CommissionFloorBook,
	type ReportOrder
} from './reports.js';
import { type Id, type PlainDate, type ReadAnswer, type Row } from '@norbital-ai/fuselage';
import { hash, unitRatio } from './commercial.js';
import { currencyDigits, fixedDecimal } from './purchase-listing.js';
type MonthlyOrder = ReportOrder;
/** The fields a statement's sign-off compares (the board and the statement create read them). */
const statementFields = [
	'number',
	'owner',
	'period',
	'currency',
	'calculation_hash',
	'amount'
] as const;
const invoiceFields = ['order', 'reference', 'total', 'currency', 'issued_on'] as const;
const paymentFields = ['order', 'invoice', 'kind', 'amount', 'settled_on', 'active'] as const;
export type CommissionInvoice = Pick<Row<'transactions'>, 'id' | (typeof invoiceFields)[number]>;
export type CommissionPayment = Pick<Row<'source_payments'>, 'id' | (typeof paymentFields)[number]>;

const isSettled = (total: BigDecimal.BigDecimal, collected: BigDecimal.BigDecimal) =>
	BigDecimal.isNegative(total)
		? BigDecimal.isLessThanOrEqualTo(collected, total)
		: BigDecimal.isPositive(total) && BigDecimal.isGreaterThanOrEqualTo(collected, total);

const refBase = (ref: string) => {
	const slash = ref.lastIndexOf('/');
	return slash >= 0 ? ref.slice(0, slash) : ref;
};

/**
 * The date an issued invoice reached full settlement from active `source_payments`, or `null` if unpaid/partial
 * (including when a later refund drops cumulative collection back below the invoice total).
 */
export function invoiceSettlementDate(
	invoice: Pick<CommissionInvoice, 'id' | 'total'>,
	payments: readonly Pick<
		CommissionPayment,
		'id' | 'invoice' | 'amount' | 'settled_on' | 'active'
	>[]
): PlainDate | null {
	if (invoice.total == null) return null;
	const total = BigDecimal.fromStringUnsafe(invoice.total);
	if (BigDecimal.isZero(total)) return null;
	const relevant = payments
		.filter((p) => p.active && p.invoice === invoice.id)
		.toSorted((a, b) => a.settled_on.localeCompare(b.settled_on) || a.id.localeCompare(b.id));
	if (!relevant.length) return null;
	const finalCollected = BigDecimal.sumAll(
		relevant.map((p) => BigDecimal.fromStringUnsafe(p.amount))
	);
	if (!isSettled(total, finalCollected)) return null;
	let running = BigDecimal.fromBigInt(0n);
	let wasSettled = false;
	let settledOn: PlainDate | null = null;
	for (const payment of relevant) {
		running = BigDecimal.sum(running, BigDecimal.fromStringUnsafe(payment.amount));
		const nowSettled = isSettled(total, running);
		if (nowSettled && !wasSettled) settledOn = payment.settled_on;
		wasSettled = nowSettled;
	}
	return settledOn;
}

/** The board's read for one month (`period`, its first day): statements, salespeople, floors, invoices, payments and invoice sales lines. */
export const boardRead = (
	period: string,
	commercial = false,
	owner?: Id<'sys_user'>,
	limit = 200
) => {
	const orderScope = {
		is: { direction: { eq: 'sales' as const }, ...(owner ? { owner: { eq: owner } } : {}) }
	};
	return {
		commission_statements: {
			where: { period: { eq: period }, ...(owner ? { owner: { eq: owner } } : {}) },
			fields: statementFields,
			limit
		},
		sys_user: {
			output: 'directory' as const,
			fields: ['name'] as const,
			...(owner ? { where: { id: { eq: owner } } } : {})
		},
		pricing_floors: {
			fields: commissionFloorFields,
			limit
		},
		warehouses: {
			fields: ['group_code'] as const,
			limit
		},
		transactions: {
			where: {
				kind: { eq: 'invoice' as const },
				status: { eq: 'issued' as const },
				order: orderScope
			},
			fields: invoiceFields,
			limit
		},
		source_payments: {
			where: {
				active: { eq: true },
				order: orderScope
			},
			fields: paymentFields,
			limit
		},
		source_sales_lines: {
			...(commercial ? { output: 'commercial' as const } : {}),
			where: {
				active: { eq: true },
				kind: { eq: 'invoice' as const },
				order: orderScope
			},
			fields: commissionFactFields,
			limit,
			order: { fields: reportFields, ...reportLayers }
		}
	} as const;
};

export const monthlyCommission = Effect.fnUntraced(function* (
	orders: readonly MonthlyOrder[],
	statements: readonly Pick<
		Row<'commission_statements'>,
		'id' | 'number' | 'owner' | 'period' | 'currency' | 'calculation_hash' | 'amount'
	>[],
	users: readonly Pick<Row<'sys_user'>, 'id' | 'name'>[],
	period: string,
	facts: readonly CommissionFact[],
	invoices: readonly CommissionInvoice[],
	payments: readonly CommissionPayment[],
	book?: CommissionFloorBook
) {
	const month = period.slice(0, 7);
	// Full settlement only: include invoice lines whose parent invoice reached 100% collection in `period`.
	const settledInvoices = new Map<string, PlainDate>();
	for (const invoice of invoices) {
		const settledOn = invoiceSettlementDate(invoice, payments);
		if (settledOn && settledOn.slice(0, 7) === month) {
			settledInvoices.set(`${invoice.order}:${invoice.reference}`, settledOn);
		}
	}
	const settledFactDate = new Map<string, PlainDate>();
	const settledFacts: CommissionFact[] = [];
	for (const fact of facts) {
		if (!fact.active || fact.kind !== 'invoice' || !fact.order) continue;
		const settledOn =
			settledInvoices.get(`${fact.order}:${fact.reference}`) ??
			settledInvoices.get(`${fact.order}:${refBase(fact.reference)}`);
		if (!settledOn) continue;
		settledFacts.push(fact);
		settledFactDate.set(fact.id, settledOn);
	}
	const groups = new Map<
		string,
		{
			owner: Row<'orders'>['owner'];
			currency: Row<'orders'>['currency'];
			orders: MonthlyOrder[];
		}
	>();
	for (const fact of settledFacts) {
		const order = orders.find((order) => order.id === fact.order);
		if (!order || order.direction !== 'sales' || order.status !== 'confirmed') continue;
		const key = `${order.owner}:${order.currency}`;
		const group = groups.get(key) ?? { owner: order.owner, currency: order.currency, orders: [] };
		if (!group.orders.some((existing) => existing.id === order.id)) group.orders.push(order);
		groups.set(key, group);
	}
	// Keep prior beneficiaries visible when their settled payments or invoices were later refunded or withdrawn.
	for (const statement of statements) {
		if (statement.period !== period) continue;
		const key = `${statement.owner}:${statement.currency}`;
		if (!groups.has(key))
			groups.set(key, { owner: statement.owner, currency: statement.currency, orders: [] });
	}
	const rows = yield* Effect.forEach(
		[...groups.values()],
		(group) =>
			Effect.forEach(
				group.orders.sort((a, b) => a.id.localeCompare(b.id)),
				(order) => {
					const actual = settledFacts
						.filter((fact) => fact.order === order.id)
						.sort((a, b) => a.id.localeCompare(b.id));
					return commissionCalculation(order, actual, book).pipe(
						Effect.map((current) => ({
							summary: {
								order: order.id,
								number: order.number,
								calculation_hash: current.calculation_hash,
								amount:
									current.amount === null
										? null
										: fixedDecimal(current.amount, Math.max(0, current.amount.scale)),
								unresolved_lines: current.unresolved_lines,
								awaiting_approval: false
							},
							// the board's detail, outside the signed snapshot: each settled invoice line, its basis quantity and settlement date
							lines: current.snapshot.lines.map((line, index) => {
								const orderLine = order.lines.find((row) => row.id === line.order_line);
								const fact = actual[index];
								const ratio =
									orderLine && line.basis_unit ? unitRatio(orderLine.unit, line.basis_unit) : null;
								return {
									...line,
									order: order.id,
									number: order.number,
									settled_on: fact ? (settledFactDate.get(fact.id) ?? null) : null,
									basis_quantity:
										ratio && BigDecimal.isPositive(ratio)
											? BigDecimal.format(
													BigDecimal.scale(
														BigDecimal.round(
															BigDecimal.multiply(
																BigDecimal.fromStringUnsafe(line.quantity),
																ratio
															),
															{ scale: 3 }
														),
														3
													)
												)
											: null
								};
							})
						}))
					);
				},
				{ concurrency: 'unbounded' }
			).pipe(
				Effect.flatMap((orders) => {
					const snapshot = orders.map((row) => row.summary);
					const lines = orders.flatMap((row) => row.lines);
					const unresolved_lines = snapshot.reduce((n, row) => n + row.unresolved_lines, 0);
					const awaiting_approval = snapshot.filter((row) => row.awaiting_approval).length;
					const digits = currencyDigits(group.currency);
					const amount =
						unresolved_lines || awaiting_approval
							? null
							: fixedDecimal(
									BigDecimal.sumAll(
										snapshot.flatMap((row) =>
											row.amount === null ? [] : [BigDecimal.fromStringUnsafe(row.amount)]
										)
									),
									digits
								);
					return hash({
						owner: group.owner,
						period,
						currency: group.currency,
						snapshot
					}).pipe(
						Effect.map((calculation_hash) => {
							const latest = statements
								.filter(
									(s) =>
										s.owner === group.owner && s.period === period && s.currency === group.currency
								)
								.sort((a, b) => b.number.localeCompare(a.number, undefined, { numeric: true }))[0];
							return {
								owner: group.owner,
								owner_name: users.find((u) => u.id === group.owner)?.name ?? '—',
								period,
								currency: group.currency,
								order_count: new Set(snapshot.map((row) => row.order)).size,
								amount,
								calculation_hash,
								snapshot,
								lines,
								unresolved_lines,
								awaiting_approval,
								latest_amount: latest?.amount ?? null,
								latest_statement: latest?.id ?? null,
								latest_number: latest?.number ?? null,
								state: awaiting_approval
									? ('awaiting_approval' as const)
									: unresolved_lines
										? ('unresolved' as const)
										: !latest
											? ('unacknowledged' as const)
											: latest.calculation_hash === calculation_hash
												? ('current' as const)
												: ('changed' as const)
							};
						})
					);
				})
			),
		{ concurrency: 'unbounded' }
	);
	return rows.toSorted(
		(a, b) => a.owner_name.localeCompare(b.owner_name) || a.currency.localeCompare(b.currency)
	);
});
type BoardRead = ReturnType<typeof boardRead>;
type BoardAnswer = ReadAnswer<BoardRead>;
export const readCommissionBoard = <E>(
	reader: ReportReader<E>,
	request: BoardRead,
	first: BoardAnswer
) =>
	Effect.all(
		{
			facts: reportPages(first.source_sales_lines, (after) =>
				Effect.map(
					reader.query({
						source_sales_lines: { ...request.source_sales_lines, after }
					}),
					(page) => page.source_sales_lines
				)
			),
			statements: reportPages(first.commission_statements, (after) =>
				Effect.map(
					reader.query({
						commission_statements: { ...request.commission_statements, after }
					}),
					(page) => page.commission_statements
				)
			),
			users: reportPages(first.sys_user, (after) =>
				Effect.map(
					reader.query({
						sys_user: { ...request.sys_user, after }
					}),
					(page) => page.sys_user
				)
			),
			floors: reportPages(first.pricing_floors, (after) =>
				Effect.map(
					reader.query({
						pricing_floors: { ...request.pricing_floors, after }
					}),
					(page) => page.pricing_floors
				)
			),
			warehouses: reportPages(first.warehouses, (after) =>
				Effect.map(
					reader.query({
						warehouses: { ...request.warehouses, after }
					}),
					(page) => page.warehouses
				)
			),
			invoices: reportPages(first.transactions, (after) =>
				Effect.map(
					reader.query({
						transactions: { ...request.transactions, after }
					}),
					(page) => page.transactions
				)
			),
			payments: reportPages(first.source_payments, (after) =>
				Effect.map(
					reader.query({
						source_payments: { ...request.source_payments, after }
					}),
					(page) => page.source_payments
				)
			)
		},
		{ concurrency: 7 }
	);

export const calculateBoard = (
	facts: BoardAnswer['source_sales_lines']['rows'],
	statements: BoardAnswer['commission_statements']['rows'],
	users: BoardAnswer['sys_user']['rows'],
	invoices: BoardAnswer['transactions']['rows'],
	payments: BoardAnswer['source_payments']['rows'],
	book: CommissionFloorBook,
	period: string
) => {
	const orders = new Map(facts.flatMap(({ order }) => (order ? [[order.id, order] as const] : [])));
	return monthlyCommission(
		[...orders.values()],
		statements,
		users,
		period,
		facts.map((fact) => ({ ...fact, order: fact.order?.id ?? null })),
		invoices,
		payments,
		book
	);
};

/** The monthly commission board: per salesperson and currency, the amount to sign off and how it stands. */
export const commissionBoard = (answer: BoardAnswer, period: string) =>
	calculateBoard(
		answer.source_sales_lines.rows,
		answer.commission_statements.rows,
		answer.sys_user.rows,
		answer.transactions.rows,
		answer.source_payments.rows,
		{ floors: answer.pricing_floors.rows, warehouses: answer.warehouses.rows },
		period
	).pipe(Effect.map((rows) => rows.map(({ snapshot, ...row }) => row)));
export const completeCommissionBoard = <E>(
	reader: ReportReader<E>,
	request: BoardRead,
	first: BoardAnswer,
	period: string
) =>
	readCommissionBoard(reader, request, first).pipe(
		Effect.flatMap(({ facts, statements, users, invoices, payments, floors, warehouses }) =>
			calculateBoard(facts, statements, users, invoices, payments, { floors, warehouses }, period)
		),
		Effect.map((rows) => rows.map(({ snapshot, ...row }) => row))
	);
/** The first day of `on`'s month: the period a board and a statement name. */
export const monthOf = (on: string) => on.slice(0, 7) + '-01';
