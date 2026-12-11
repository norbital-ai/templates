import { BigDecimal, DateTime, Effect } from 'effect';
import {
	chunked,
	commissionCalculation,
	commissionFactFields,
	commissionFloorFields,
	readAllPages,
	reportFields,
	reportLayers,
	reportPages,
	type ReportReader,
	type CommissionFact,
	type CommissionFloor,
	type CommissionFloorBook,
	type ReportOrder
} from './reports.js';
import { PlainDate, type Id, type ReadAnswer, type Row } from '@norbital-ai/fuselage';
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
type CommissionInvoice = Pick<Row<'transactions'>, 'id' | (typeof invoiceFields)[number]>;
type CommissionPayment = Pick<Row<'source_payments'>, 'id' | (typeof paymentFields)[number]>;

const isSettled = (total: BigDecimal.BigDecimal, collected: BigDecimal.BigDecimal) =>
	BigDecimal.isNegative(total)
		? BigDecimal.isLessThanOrEqualTo(collected, total)
		: BigDecimal.isPositive(total) && BigDecimal.isGreaterThanOrEqualTo(collected, total);

const refBase = (ref: string) => {
	const slash = ref.lastIndexOf('/');
	return slash >= 0 ? ref.slice(0, slash) : ref;
};

const monthBounds = (period: PlainDate) => {
	const start = PlainDate.unsafe(period.slice(0, 7) + '-01');
	const end = PlainDate.unsafe(
		DateTime.formatIsoDateUtc(DateTime.endOf(DateTime.makeUnsafe(start), 'month'))
	);
	return { start, end };
};

function groupActivePaymentsByInvoice<
	P extends Pick<CommissionPayment, 'id' | 'invoice' | 'amount' | 'settled_on' | 'active'>
>(payments: readonly P[]): Map<string, P[]> {
	const byInvoice = new Map<string, P[]>();
	for (const payment of payments) {
		if (!payment.active || !payment.invoice) continue;
		const list = byInvoice.get(payment.invoice);
		if (list) list.push(payment);
		else byInvoice.set(payment.invoice, [payment]);
	}
	return byInvoice;
}

function settledInvoicesForMonth(
	invoices: readonly Pick<CommissionInvoice, 'id' | 'order' | 'reference' | 'total'>[],
	payments: readonly Pick<
		CommissionPayment,
		'id' | 'invoice' | 'amount' | 'settled_on' | 'active'
	>[],
	month: string
) {
	const paymentsByInvoice = groupActivePaymentsByInvoice(payments);
	const settledInvoices = new Map<string, PlainDate>();
	const settledOrderIds = new Set<Id<'orders'>>();
	for (const invoice of invoices) {
		const invoicePayments = paymentsByInvoice.get(invoice.id);
		if (!invoicePayments) continue;
		const settledOn = invoiceSettlementDate(invoice, invoicePayments);
		if (settledOn && settledOn.slice(0, 7) === month) {
			settledInvoices.set(`${invoice.order}:${invoice.reference}`, settledOn);
			settledOrderIds.add(invoice.order);
		}
	}
	return { settledInvoices, settledOrderIds };
}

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

/** The board's read for one month (`period`, its first day): statements, salespeople, warehouses, invoices, payments and invoice sales lines. */
export const boardRead = (
	period: PlainDate,
	commercial = false,
	owner?: Id<'sys_user'>,
	limit = 200
) => {
	const orderScope = {
		is: {
			direction: { eq: 'sales' as const },
			status: { eq: 'confirmed' as const },
			...(owner ? { owner: { eq: owner } } : {})
		}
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
			...(owner ? { where: { id: { eq: owner } } } : {}),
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
				invoice: { is_null: false },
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

const monthlyCommission = Effect.fnUntraced(function* (
	orders: readonly MonthlyOrder[],
	statements: readonly Pick<
		Row<'commission_statements'>,
		'id' | 'number' | 'owner' | 'period' | 'currency' | 'calculation_hash' | 'amount'
	>[],
	users: readonly Pick<Row<'sys_user'>, 'id' | 'name'>[],
	period: PlainDate,
	facts: readonly CommissionFact[],
	invoices: readonly CommissionInvoice[],
	payments: readonly CommissionPayment[],
	book?: CommissionFloorBook
) {
	const month = period.slice(0, 7);
	// Full settlement only: include invoice lines whose parent invoice reached 100% collection in `period` (O(N + M)).
	const { settledInvoices } = settledInvoicesForMonth(invoices, payments, month);
	const settledFactDate = new Map<string, PlainDate>();
	const settledFactsByOrder = new Map<string, CommissionFact[]>();
	const ordersById = new Map<string, MonthlyOrder>(orders.map((order) => [order.id, order]));
	const usersById = new Map<string, string>(users.map((user) => [user.id, user.name]));
	const latestByKey = new Map<string, (typeof statements)[number]>();
	for (const statement of statements) {
		if (statement.period !== period) continue;
		const key = `${statement.owner}:${statement.currency}`;
		const existing = latestByKey.get(key);
		if (
			!existing ||
			statement.number.localeCompare(existing.number, undefined, { numeric: true }) > 0
		) {
			latestByKey.set(key, statement);
		}
	}
	const groups = new Map<
		string,
		{
			owner: Row<'orders'>['owner'];
			currency: Row<'orders'>['currency'];
			orders: Map<string, MonthlyOrder>;
		}
	>();
	for (const fact of facts) {
		if (!fact.active || fact.kind !== 'invoice' || !fact.order) continue;
		const settledOn =
			settledInvoices.get(`${fact.order}:${fact.reference}`) ??
			settledInvoices.get(`${fact.order}:${refBase(fact.reference)}`);
		if (!settledOn) continue;
		settledFactDate.set(fact.id, settledOn);
		const orderFacts = settledFactsByOrder.get(fact.order);
		if (orderFacts) orderFacts.push(fact);
		else settledFactsByOrder.set(fact.order, [fact]);
		const order = ordersById.get(fact.order);
		if (!order || order.direction !== 'sales' || order.status !== 'confirmed') continue;
		const key = `${order.owner}:${order.currency}`;
		const group = groups.get(key) ?? {
			owner: order.owner,
			currency: order.currency,
			orders: new Map<string, MonthlyOrder>()
		};
		group.orders.set(order.id, order);
		groups.set(key, group);
	}
	// Keep prior beneficiaries visible when their settled payments or invoices were later refunded or withdrawn.
	for (const statement of statements) {
		if (statement.period !== period) continue;
		const key = `${statement.owner}:${statement.currency}`;
		if (!groups.has(key))
			groups.set(key, {
				owner: statement.owner,
				currency: statement.currency,
				orders: new Map<string, MonthlyOrder>()
			});
	}
	const rows = yield* Effect.forEach(
		[...groups.values()],
		(group) =>
			Effect.forEach(
				[...group.orders.values()].sort((a, b) => a.id.localeCompare(b.id)),
				(order) => {
					const actual = (settledFactsByOrder.get(order.id) ?? []).toSorted((a, b) =>
						a.id.localeCompare(b.id)
					);
					const orderLinesById = new Map<string, (typeof order.lines)[number]>(
						order.lines.map((row) => [row.id, row])
					);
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
								// retained to satisfy commission_statements.snapshot JSON shape until schema retirement
								awaiting_approval: false
							},
							// the board's detail, outside the signed snapshot: each settled invoice line, its basis quantity and settlement date
							lines: current.snapshot.lines.map((line, index) => {
								const orderLine = orderLinesById.get(line.order_line);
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
				Effect.map((orders) => {
					const snapshot = orders.map((row) => row.summary);
					const lines = orders.flatMap((row) => row.lines);
					const unresolved_lines = snapshot.reduce((n, row) => n + row.unresolved_lines, 0);
					const digits = currencyDigits(group.currency);
					const amount = unresolved_lines
						? null
						: fixedDecimal(
								BigDecimal.sumAll(
									snapshot.flatMap((row) =>
										row.amount === null ? [] : [BigDecimal.fromStringUnsafe(row.amount)]
									)
								),
								digits
							);
					const calculation_hash = hash({
						owner: group.owner,
						period,
						currency: group.currency,
						snapshot
					});
					const latest = latestByKey.get(`${group.owner}:${group.currency}`);
					return {
						owner: group.owner,
						owner_name: usersById.get(group.owner) ?? '—',
						period,
						currency: group.currency,
						order_count: new Set(snapshot.map((row) => row.order)).size,
						amount,
						calculation_hash,
						snapshot,
						lines,
						unresolved_lines,
						latest_amount: latest?.amount ?? null,
						latest_statement: latest?.id ?? null,
						latest_number: latest?.number ?? null,
						state: unresolved_lines
							? ('unresolved' as const)
							: !latest
								? ('unacknowledged' as const)
								: latest.calculation_hash === calculation_hash
									? ('current' as const)
									: ('changed' as const)
					};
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
/**
 * The floors the month's invoice lines are judged against: their products, in their orders' currencies and warehouse
 * regions, on or before the latest order date (`floorFor` picks each line's own).
 */
const factFloors = <E>(
	reader: ReportReader<E>,
	facts: BoardAnswer['source_sales_lines']['rows'],
	warehouses: readonly Pick<Row<'warehouses'>, 'id' | 'group_code'>[],
	pageLimit: number
) => {
	const orders = facts.flatMap(({ order }) => (order ? [order] : []));
	const products = [
		...new Set(
			facts.flatMap(
				({ order, order_line }) =>
					order?.lines.find((line) => line.id === order_line)?.product ?? []
			)
		)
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
export const readCommissionBoard = <E>(
	reader: ReportReader<E>,
	request: BoardRead,
	first: BoardAnswer
) =>
	Effect.gen(function* () {
		const meta = yield* Effect.all(
			{
				statements: reportPages(
					first.commission_statements,
					(after) =>
						Effect.map(
							reader.query({
								commission_statements: { ...request.commission_statements, after }
							}),
							(page) => page.commission_statements
						),
					() =>
						Effect.map(
							reader.query({ commission_statements: request.commission_statements }),
							(page) => page.commission_statements
						)
				),
				users: reportPages(
					first.sys_user,
					(after) =>
						Effect.map(
							reader.query({
								sys_user: { ...request.sys_user, after }
							}),
							(page) => page.sys_user
						),
					() => Effect.map(reader.query({ sys_user: request.sys_user }), (page) => page.sys_user)
				),
				warehouses: reportPages(
					first.warehouses,
					(after) =>
						Effect.map(
							reader.query({
								warehouses: { ...request.warehouses, after }
							}),
							(page) => page.warehouses
						),
					() =>
						Effect.map(reader.query({ warehouses: request.warehouses }), (page) => page.warehouses)
				)
			},
			{ concurrency: 3 }
		);
		const needsScopedFetch =
			first.source_payments.next !== null ||
			first.transactions.next !== null ||
			first.source_sales_lines.next !== null;
		if (!needsScopedFetch) {
			const rest = yield* Effect.all(
				{
					invoices: reportPages(
						first.transactions,
						(after) =>
							Effect.map(
								reader.query({ transactions: { ...request.transactions, after } }),
								(page) => page.transactions
							),
						() =>
							Effect.map(
								reader.query({ transactions: request.transactions }),
								(page) => page.transactions
							)
					),
					payments: reportPages(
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
					),
					facts: reportPages(
						first.source_sales_lines,
						(after) =>
							Effect.map(
								reader.query({ source_sales_lines: { ...request.source_sales_lines, after } }),
								(page) => page.source_sales_lines
							),
						() =>
							Effect.map(
								reader.query({ source_sales_lines: request.source_sales_lines }),
								(page) => page.source_sales_lines
							)
					)
				},
				{ concurrency: 3 }
			);
			return {
				...meta,
				...rest,
				floors: yield* factFloors(reader, rest.facts, meta.warehouses, request.warehouses.limit)
			};
		}
		// Month-scoped resolution when any fact/payment/invoice table spans multiple pages:
		// 1) Find only active invoice-linked payments in `period` (via `by_active_settled` index).
		// 2) Load only those candidate invoices and ALL their active payments (including earlier partials & later refunds).
		// 3) Load `source_sales_lines` only for orders with at least one invoice reaching full settlement in `period`.
		const period = request.commission_statements.where.period.eq;
		const { start, end } = monthBounds(period);
		const pageLimit = Math.max(request.source_payments.limit, 1);
		const periodPayments = yield* readAllPages((after) =>
			Effect.map(
				reader.query({
					source_payments: {
						where: {
							...request.source_payments.where,
							settled_on: { gte: start, lte: end }
						},
						fields: ['invoice'] as const,
						limit: pageLimit,
						...(after ? { after } : {})
					}
				}),
				(page) => page.source_payments
			)
		);
		const candidateInvoiceIds = [
			...new Set(periodPayments.flatMap((row) => (row.invoice ? [row.invoice] : [])))
		];
		if (candidateInvoiceIds.length === 0) {
			const emptyInvoices: BoardAnswer['transactions']['rows'] = [];
			const emptyPayments: BoardAnswer['source_payments']['rows'] = [];
			const emptyFacts: BoardAnswer['source_sales_lines']['rows'] = [];
			const emptyFloors: readonly CommissionFloor[] = [];
			return {
				...meta,
				invoices: emptyInvoices,
				payments: emptyPayments,
				facts: emptyFacts,
				floors: emptyFloors
			};
		}
		const [invoiceBatches, paymentBatches] = yield* Effect.all(
			[
				Effect.forEach(
					chunked(candidateInvoiceIds, 500),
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
										limit: Math.max(request.transactions.limit, 1),
										...(after ? { after } : {})
									}
								}),
								(page) => page.transactions
							)
						),
					{ concurrency: 4 }
				),
				Effect.forEach(
					chunked(candidateInvoiceIds, 500),
					(batch) =>
						readAllPages((after) =>
							Effect.map(
								reader.query({
									source_payments: {
										where: {
											active: { eq: true },
											invoice: { in: batch }
										},
										fields: paymentFields,
										limit: pageLimit,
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
		);
		const invoices = invoiceBatches.flat();
		const payments = paymentBatches.flat();
		const { settledOrderIds } = settledInvoicesForMonth(invoices, payments, period.slice(0, 7));
		const factBatches =
			settledOrderIds.size > 0
				? yield* Effect.forEach(
						chunked([...settledOrderIds], 500),
						(batch) =>
							readAllPages((after) =>
								Effect.map(
									reader.query({
										source_sales_lines: {
											...request.source_sales_lines,
											where: {
												active: { eq: true },
												kind: { eq: 'invoice' as const },
												order: { in: batch }
											},
											...(after ? { after } : {})
										}
									}),
									(page) => page.source_sales_lines
								)
							),
						{ concurrency: 4 }
					)
				: [];
		const facts = factBatches.flat();
		return {
			...meta,
			invoices,
			payments,
			facts,
			floors: yield* factFloors(reader, facts, meta.warehouses, request.warehouses.limit)
		};
	});

export const calculateBoard = (
	facts: BoardAnswer['source_sales_lines']['rows'],
	statements: BoardAnswer['commission_statements']['rows'],
	users: BoardAnswer['sys_user']['rows'],
	invoices: BoardAnswer['transactions']['rows'],
	payments: BoardAnswer['source_payments']['rows'],
	book: CommissionFloorBook,
	period: PlainDate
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

export const completeCommissionBoard = <E>(
	reader: ReportReader<E>,
	request: BoardRead,
	first: BoardAnswer,
	period: PlainDate
) =>
	readCommissionBoard(reader, request, first).pipe(
		Effect.flatMap(({ facts, statements, users, invoices, payments, floors, warehouses }) =>
			calculateBoard(facts, statements, users, invoices, payments, { floors, warehouses }, period)
		),
		Effect.map((rows) => rows.map(({ snapshot, ...row }) => row))
	);

/**
 * Lightweight live-view read for one commission month: statements, users, warehouses, and ONLY the
 * active invoice-linked payments settled in `period`. Avoids subscribing to unfiltered `transactions`
 * and `source_sales_lines` pages that get discarded on real datasets.
 */
export const boardPeriodRead = (period: PlainDate, owner?: Id<'sys_user'>, limit = 200) => {
	const { start, end } = monthBounds(period);
	const orderScope = {
		is: {
			direction: { eq: 'sales' as const },
			status: { eq: 'confirmed' as const },
			...(owner ? { owner: { eq: owner } } : {})
		}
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
			...(owner ? { where: { id: { eq: owner } } } : {}),
			limit
		},
		warehouses: {
			fields: ['group_code'] as const,
			limit
		},
		source_payments: {
			where: {
				active: { eq: true },
				invoice: { is_null: false },
				settled_on: { gte: start, lte: end },
				order: orderScope
			},
			fields: ['invoice'] as const,
			limit
		}
	} as const;
};
export type BoardPeriodRead = ReturnType<typeof boardPeriodRead>;
export type BoardPeriodAnswer = ReadAnswer<BoardPeriodRead>;

/** Resolves one month's commission board starting from `boardPeriodRead` (zero extra fetches when no payments settled in `period`). */
export const completeCommissionBoardFromPeriod = <E>(
	reader: ReportReader<E>,
	request: BoardPeriodRead,
	first: BoardPeriodAnswer,
	period: PlainDate,
	commercial = false
) =>
	Effect.gen(function* () {
		const pageLimit = Math.max(request.source_payments.limit, 1);
		const [statements, users, warehouses, periodPayments] = yield* Effect.all(
			[
				reportPages(
					first.commission_statements,
					(after) =>
						Effect.map(
							reader.query({
								commission_statements: { ...request.commission_statements, after }
							}),
							(page) => page.commission_statements
						),
					() =>
						Effect.map(
							reader.query({ commission_statements: request.commission_statements }),
							(page) => page.commission_statements
						)
				),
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
		const candidateInvoiceIds = [
			...new Set(periodPayments.flatMap((row) => (row.invoice ? [row.invoice] : [])))
		];
		if (candidateInvoiceIds.length === 0) {
			return yield* calculateBoard(
				[],
				statements,
				users,
				[],
				[],
				{ floors: [], warehouses },
				period
			).pipe(Effect.map((rows) => rows.map(({ snapshot, ...row }) => row)));
		}
		const [invoiceBatches, paymentBatches] = yield* Effect.all(
			[
				Effect.forEach(
					chunked(candidateInvoiceIds, 500),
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
										limit: pageLimit,
										...(after ? { after } : {})
									}
								}),
								(page) => page.transactions
							)
						),
					{ concurrency: 4 }
				),
				Effect.forEach(
					chunked(candidateInvoiceIds, 500),
					(batch) =>
						readAllPages((after) =>
							Effect.map(
								reader.query({
									source_payments: {
										where: {
											active: { eq: true },
											invoice: { in: batch }
										},
										fields: paymentFields,
										limit: pageLimit,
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
		);
		const invoices = invoiceBatches.flat();
		const payments = paymentBatches.flat();
		const { settledOrderIds } = settledInvoicesForMonth(invoices, payments, period.slice(0, 7));
		const factBatches =
			settledOrderIds.size > 0
				? yield* Effect.forEach(
						chunked([...settledOrderIds], 500),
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
											limit: pageLimit,
											order: { fields: reportFields, ...reportLayers },
											...(after ? { after } : {})
										}
									}),
									(page) => page.source_sales_lines
								)
							),
						{ concurrency: 4 }
					)
				: [];
		const facts = factBatches.flat();
		const floors = yield* factFloors(reader, facts, warehouses, request.warehouses.limit);
		return yield* calculateBoard(
			facts,
			statements,
			users,
			invoices,
			payments,
			{ floors, warehouses },
			period
		).pipe(Effect.map((rows) => rows.map(({ snapshot, ...row }) => row)));
	});
/** The first day of `on`'s month: the period a board and a statement name. */
export const monthOf = (on: string): PlainDate => PlainDate.unsafe(on.slice(0, 7) + '-01');
