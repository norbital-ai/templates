import { commissionRule, commissionRuleFields } from './commission-expressions.js';
import { remainingShare, cashPortion, type CashShare } from './commission-cash.js';
import { BigDecimal, DateTime, Effect } from 'effect';
import {
	chunked,
	ReportRowsChanged,
	commissionCalculation,
	bookedNet,
	bookedMargin,
	orderEstimate,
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
const commissionFields = (commercial: boolean) =>
	commercial
		? commissionFactFields
		: ([...commissionFactFields, 'booked_cost', 'booked_cost_currency'] as const);
type MonthlyOrder = ReportOrder &
	Pick<Row<'orders'>, 'kingdee'> & {
		readonly commission_payouts: readonly Pick<
			Row<'commission_payouts'>,
			'allocations' | 'sequence'
		>[];
	};
/** The fields a statement's sign-off compares (the board and the statement create read them). */
const statementFields = [
	'number',
	'owner',
	'period',
	'currency',
	'calculation_hash',
	'amount'
] as const;
const invoiceFields = ['order', 'erp_id', 'total', 'currency', 'issued_on'] as const;
const paymentFields = [
	'order',
	'invoice',
	'allocations',
	'kind',
	'amount',
	'settled_on',
	'active'
] as const;
type CommissionInvoice = Pick<Row<'transactions'>, 'id' | (typeof invoiceFields)[number]>;
type CommissionPayment = Pick<Row<'source_payments'>, 'id' | (typeof paymentFields)[number]>;

const monthBounds = (period: PlainDate) => {
	const start = PlainDate.unsafe(period.slice(0, 7) + '-01');
	const end = PlainDate.unsafe(
		DateTime.formatIsoDateUtc(DateTime.endOf(DateTime.makeUnsafe(start), 'month'))
	);
	return { start, end };
};

// A receipt settles particular Kingdee invoice entries. An SO, product or bill number
// can recur on multiple lines. Only the physical detail may earn its share of cash.
function periodInvoices(
	invoices: readonly CommissionInvoice[],
	payments: readonly CommissionPayment[],
	month: string
) {
	const touched = new Set(
		payments.flatMap((p) =>
			p.active &&
			p.invoice &&
			(p.kind === 'receipt' || p.kind === 'refund') &&
			p.settled_on.slice(0, 7) === month
				? [p.invoice]
				: []
		)
	);
	return new Map(invoices.filter((i) => touched.has(i.id)).map((i) => [i.id, i]));
}
type PaidFact = CommissionFact &
	Pick<Row<'source_sales_lines'>, 'external_code' | 'tax_amount' | 'freight'> &
	Partial<Pick<Row<'source_sales_lines'>, 'booked_cost' | 'booked_cost_currency'>>;

export function commissionReview(
	fact: Pick<
		PaidFact,
		'booked_cost' | 'booked_cost_currency' | 'net_amount' | 'currency' | 'freight'
	>,
	treatment: MonthlyOrder['freight_treatment'],
	rate?: string | null
) {
	// The commercial output omits both booked cost fields. Never disclose a margin through a flag.
	if (!('booked_cost' in fact)) return null;
	if (fact.booked_cost == null || !fact.booked_cost_currency) return 'missing_cost' as const;
	const net = bookedNet(fact.net_amount, fact.freight, treatment);
	const { margin } = bookedMargin(
		net,
		fact.currency,
		BigDecimal.fromStringUnsafe(fact.booked_cost),
		fact.booked_cost_currency,
		rate
	);
	if (margin === null) return 'unknown_margin' as const;
	return BigDecimal.isNegative(margin) ? ('loss' as const) : null;
}
function allocatedShares(
	invoices: readonly CommissionInvoice[],
	payments: readonly CommissionPayment[],
	month: string,
	facts: readonly PaidFact[],
	orders: readonly MonthlyOrder[]
) {
	const issued = periodInvoices(invoices, payments, month);
	const byLine = new Map(
		facts
			.filter((f) => f.active && f.kind === 'invoice' && f.order)
			.map((f) => [f.order + ':' + f.external_code, f])
	);
	const amounts = new Map<
		string,
		{
			gross: string;
			line: string;
			order: string;
			parts: ({ payment: string } & Pick<
				CommissionPayment,
				'amount' | 'settled_on' | 'kind' | 'active'
			>)[];
		}
	>();
	for (const payment of payments) {
		if (
			!payment.invoice ||
			!issued.has(payment.invoice) ||
			!payment.active ||
			(payment.kind !== 'receipt' && payment.kind !== 'refund') ||
			payment.settled_on.slice(0, 7) > month
		)
			continue;
		const invoice = issued.get(payment.invoice);
		if (!invoice || invoice.order !== payment.order || !payment.allocations?.length) return null;
		const sum = BigDecimal.sumAll(
			payment.allocations.map((entry) => BigDecimal.fromStringUnsafe(entry.amount))
		);
		if (!BigDecimal.equals(sum, BigDecimal.fromStringUnsafe(payment.amount))) return null;
		const bill = invoice.erp_id.split(':').slice(0, 2).join(':');
		for (const entry of payment.allocations) {
			const fact = byLine.get(invoice.order + ':' + entry.line);
			if (
				!fact ||
				!entry.line.startsWith(bill + ':') ||
				fact.net_amount === null ||
				fact.tax_amount === null ||
				fact.currency !== invoice.currency
			)
				return null;
			const gross = BigDecimal.fromStringUnsafe(entry.gross);
			if (
				BigDecimal.isZero(gross) ||
				!BigDecimal.equals(
					gross,
					BigDecimal.sum(
						BigDecimal.fromStringUnsafe(fact.net_amount),
						BigDecimal.fromStringUnsafe(fact.tax_amount)
					)
				)
			)
				return null;
			const held = amounts.get(fact.id) ?? {
				gross: entry.gross,
				parts: [],
				order: invoice.order,
				line: entry.line
			};
			held.parts.push({
				payment: payment.id,
				active: true,
				kind: payment.kind,
				amount: entry.amount,
				settled_on: payment.settled_on
			});
			amounts.set(fact.id, held);
		}
	}
	const shares = new Map<string, CashShare>();
	const history = new Map(
		orders.map((o) => [
			String(o.id),
			o.commission_payouts.some((p) => !p.allocations?.length || !p.sequence)
				? null
				: Map.groupBy(
						o.commission_payouts.flatMap((p) => p.allocations ?? []),
						(a) => a.line
					)
		])
	);
	for (const [id, { gross, parts, order, line }] of amounts) {
		const paid = history.get(order);
		if (!paid) continue;
		const share = remainingShare(line, gross, parts, month, paid.get(line) ?? []);
		if (share) shares.set(id, share);
	}
	return shares;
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
		commission_rules: { fields: ['currency', 'effective_on'] as const, limit },
		commission_statements: {
			where: { period: { eq: period }, ...(owner ? { owner: { eq: owner } } : {}) },
			fields: [...statementFields, 'order_count'] as const,
			payouts: { fields: ['paid_at'] as const, limit: 1 },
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
			fields: commissionFields(commercial),
			limit,
			order: {
				fields: [...reportFields, 'kingdee'] as const,
				...reportLayers,
				commission_payouts: { fields: ['allocations', 'sequence'] as const }
			}
		}
	} as const;
};

const monthlyCommission = Effect.fnUntraced(function* (
	orders: readonly MonthlyOrder[],
	statements: BoardAnswer['commission_statements']['rows'],
	users: readonly Pick<Row<'sys_user'>, 'id' | 'name'>[],
	period: PlainDate,
	facts: readonly PaidFact[],
	invoices: readonly CommissionInvoice[],
	payments: readonly CommissionPayment[],
	book?: CommissionFloorBook
) {
	const month = period.slice(0, 7);
	const excluded = new Set(
		orders.filter((o) => beforeCommissionPlan(o, book?.planStarts)).map((o) => o.id)
	);
	const shares = allocatedShares(
		invoices.filter((i) => !excluded.has(i.order)),
		payments,
		month,
		facts,
		orders
	);
	if (!shares) return yield* new ReportRowsChanged();
	const paidFactsByOrder = new Map<string, PaidFact[]>();
	const ordersById = new Map<string, MonthlyOrder>(orders.map((order) => [order.id, order]));
	const usersById = new Map<string, string>(users.map((user) => [user.id, user.name]));
	const latestByKey = new Map<string, (typeof statements)[number]>();
	for (const statement of statements) {
		if (statement.period !== period || statement.payouts.length) continue;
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
		const cash = shares.get(fact.id);
		const order = ordersById.get(fact.order);
		if (
			!cash ||
			!order ||
			order.direction !== 'sales' ||
			order.status !== 'confirmed' ||
			!order.kingdee?.fid ||
			order.kingdee.status === 'void'
		)
			continue;
		const orderFacts = paidFactsByOrder.get(fact.order);
		const paid = { ...fact, cash };
		if (orderFacts) orderFacts.push(paid);
		else paidFactsByOrder.set(fact.order, [paid]);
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
		if (statement.period !== period || statement.payouts.length) continue;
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
					const actual = (paidFactsByOrder.get(order.id) ?? []).toSorted((a, b) =>
						a.id.localeCompare(b.id)
					);
					const orderLinesById = new Map<string, (typeof order.lines)[number]>(
						order.lines.map((row) => [row.id, row])
					);
					// The seller can verify the payout without seeing the finance-only evidence.
					// Sign the evidence separately so a cost correction invalidates a stale approval.
					const inputs = actual.map(({ booked_cost, booked_cost_currency, ...fact }) => fact);
					const evidence = actual.some((fact) => 'booked_cost' in fact)
						? hash({
								freight: order.freight_treatment,
								rate: order.kingdee?.exchange_rate ?? null,
								costs: actual.map(({ booked_cost, booked_cost_currency }) => [
									booked_cost,
									booked_cost_currency
								])
							})
						: null;
					return commissionCalculation(order, inputs, book).pipe(
						Effect.map((current) => ({
							evidence,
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
							// the board's detail, outside the signed snapshot: invoice line, cash-weighted quantity and last receipt or refund date
							lines: current.snapshot.lines.map((line, index) => {
								const orderLine = orderLinesById.get(line.order_line);
								const fact = actual[index];
								const ratio =
									orderLine && line.basis_unit ? unitRatio(orderLine.unit, line.basis_unit) : null;
								return {
									...line,
									review: fact
										? commissionReview(fact, order.freight_treatment, order.kingdee?.exchange_rate)
										: null,
									order: order.id,
									number: order.number,
									settled_on: fact?.cash?.last ?? null,
									allocation: fact?.cash?.allocation ?? null,
									payout_sequence: order.commission_payouts.length + 1,
									invoice: fact?.reference ?? '',
									ordered_on: order.ordered_on,
									basis_quantity:
										ratio && BigDecimal.isPositive(ratio) && fact?.cash
											? BigDecimal.format(
													cashPortion(
														BigDecimal.multiply(BigDecimal.fromStringUnsafe(line.quantity), ratio),
														fact.cash,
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
					const review_count = lines.filter((line) => line.review !== null).length;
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
					const payoutHash = hash({
						owner: group.owner,
						period,
						currency: group.currency,
						snapshot
					});
					const evidence = orders.flatMap((row) => (row.evidence ? [row.evidence] : []));
					const calculation_hash = evidence.length ? payoutHash + '.' + hash(evidence) : payoutHash;
					const latest = latestByKey.get(`${group.owner}:${group.currency}`);
					return {
						owner: group.owner,
						review_count,
						paid_at: null,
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
								: latest.calculation_hash === calculation_hash ||
									  (!evidence.length && latest.calculation_hash.startsWith(payoutHash + '.'))
									? ('current' as const)
									: ('changed' as const)
					};
				})
			),
		{ concurrency: 'unbounded' }
	);
	const paid = statements
		.filter((s) => s.period === period && s.payouts.length)
		.map((s) => ({
			owner: s.owner,
			owner_name: usersById.get(s.owner) ?? '—',
			period,
			currency: s.currency,
			paid_at: s.payouts[0]?.paid_at ?? null,
			amount: s.amount,
			order_count: s.order_count,
			latest_amount: s.amount,
			latest_statement: s.id,
			latest_number: s.number,
			calculation_hash: s.calculation_hash,
			state: 'paid' as const,
			snapshot: [],
			lines: [],
			unresolved_lines: 0,
			review_count: 0
		}));
	return [...rows, ...paid].toSorted(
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
	warehouses: CommissionFloorBook['warehouses'],
	pageLimit: number
) => {
	const orders = new Map(facts.flatMap(({ order }) => (order ? [[order.id, order] as const] : [])));
	return orderFloors(reader, [...orders.values()], warehouses, pageLimit);
};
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
	request: BoardRead['commission_rules'],
	first: BoardAnswer['commission_rules']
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

export const readCommissionBoard = <E>(
	reader: ReportReader<E>,
	request: BoardRead,
	first: BoardAnswer
) =>
	Effect.gen(function* () {
		const meta = yield* Effect.all(
			{
				planStarts: readPlanStarts(reader, request.commission_rules, first.commission_rules),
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
		// 2) Load only those candidate invoices and ALL their active payments (including earlier partials, excluding future cash when calculating).
		// 3) Load `source_sales_lines` only for orders with at least one invoice receiving cash or a refund in `period`.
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
		const paidOrderIds = new Set(
			[...periodInvoices(invoices, payments, period.slice(0, 7)).values()].map((i) => i.order)
		);
		const factBatches =
			paidOrderIds.size > 0
				? yield* Effect.forEach(
						chunked([...paidOrderIds], 500),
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
		Effect.flatMap(
			({ facts, statements, users, invoices, payments, floors, warehouses, planStarts }) =>
				calculateBoard(
					facts,
					statements,
					users,
					invoices,
					payments,
					{ floors, warehouses, planStarts },
					period
				)
		),
		Effect.map((rows) => rows.map(({ snapshot, ...row }) => row))
	);

/**
 * Lightweight live-view read for one commission month: statements, users, warehouses, and ONLY the
 * active invoice-linked payments settled in `period`. Avoids subscribing to unfiltered `transactions`
 * and `source_sales_lines` pages that get discarded on real datasets.
 */
export const boardPeriodRead = (
	period: PlainDate,
	owner?: Id<'sys_user'>,
	limit = 200,
	commercial = false
) => {
	const { start, end } = monthBounds(period);
	const orderScope = {
		is: {
			direction: { eq: 'sales' as const },
			status: { eq: 'confirmed' as const },
			...(owner ? { owner: { eq: owner } } : {})
		}
	};
	return {
		commission_payouts: {
			...(commercial ? { output: 'marker' as const } : {}),
			aggregate: { count: true }
		},
		orders: { where: orderScope.is, aggregate: { count: true, max: ['updated_at'] as const } },
		// A corrected historical floor can unblock a month without another receipt.
		pricing_floors: { aggregate: { count: true, max: ['updated_at'] } },
		commission_rules: { fields: ['currency', 'effective_on'] as const, limit },
		commission_statements: {
			where: { period: { eq: period }, ...(owner ? { owner: { eq: owner } } : {}) },
			fields: [...statementFields, 'order_count'] as const,
			payouts: { fields: ['paid_at'] as const, limit: 1 },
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
		// A receipt can arrive one poll before its invoice facts. Keep this aggregate in the
		// same subscription so the displayed board refreshes when the matching lines arrive.
		source_sales_lines: {
			...(commercial ? { output: 'commercial' as const } : {}),
			where: { active: { eq: true }, kind: { eq: 'invoice' as const }, order: orderScope },
			aggregate: { count: true, max: ['updated_at'] }
		},
		source_payments: {
			where: {
				active: { eq: true },
				kind: { in: ['receipt', 'refund'] as const },
				invoice: { is_null: false },
				settled_on: { gte: start, lte: end },
				order: orderScope
			},
			fields: ['invoice', 'amount', 'kind', 'settled_on', 'updated_at'] as const,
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
		const [planStarts, statements, users, warehouses, periodPayments] = yield* Effect.all(
			[
				readPlanStarts(reader, request.commission_rules, first.commission_rules),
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
				{ floors: [], warehouses, planStarts },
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
		const paidOrderIds = new Set(
			[...periodInvoices(invoices, payments, period.slice(0, 7)).values()].map((i) => i.order)
		);
		const factBatches =
			paidOrderIds.size > 0
				? yield* Effect.forEach(
						chunked([...paidOrderIds], 500),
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
											fields: commissionFields(commercial),
											limit: pageLimit,
											order: {
												fields: [...reportFields, 'kingdee'] as const,
												...reportLayers,
												commission_payouts: { fields: ['allocations', 'sequence'] as const }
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
		const floors = yield* factFloors(reader, facts, warehouses, request.warehouses.limit);
		return yield* calculateBoard(
			facts,
			statements,
			users,
			invoices,
			payments,
			{ floors, warehouses, planStarts },
			period
		).pipe(Effect.map((rows) => rows.map(({ snapshot, ...row }) => row)));
	});
/** The first day of `on`'s month: the period a board and a statement name. */
export const monthOf = (on: string): PlainDate => PlainDate.unsafe(on.slice(0, 7) + '-01');

/** Estimates use the order month. Only drafts consult today's list of dated rules. */
export const estimateRead = (period: PlainDate, drafts: boolean, limit = 200) => {
	const { start, end } = monthBounds(period);
	return {
		orders: {
			where: {
				direction: { eq: 'sales' as const },
				status: { eq: drafts ? ('draft' as const) : ('confirmed' as const) },
				ordered_on: { gte: start, lte: end },
				archived: { eq: false }
			},
			fields: [...reportFields, 'kingdee'] as const,
			...reportLayers,
			commission_payouts: { fields: ['paid_at'] as const, limit: 1 },
			limit
		},
		pricing_floors: { aggregate: { count: true, max: ['updated_at'] } },
		commission_rules: {
			fields: [...commissionRuleFields, 'active'] as const,
			limit
		},
		warehouses: { fields: ['group_code'] as const, limit }
	} as const;
};
type EstimateRead = ReturnType<typeof estimateRead>;
export const readEstimates = <E>(
	reader: ReportReader<E>,
	req: EstimateRead,
	first: ReadAnswer<EstimateRead>
) =>
	Effect.gen(function* () {
		const [all, rules, warehouses] = yield* Effect.all(
			[
				reportPages(
					first.orders,
					(after) =>
						Effect.map(reader.query({ orders: { ...req.orders, after } }), (p) => p.orders),
					() => Effect.map(reader.query({ orders: req.orders }), (p) => p.orders)
				),
				reportPages(
					first.commission_rules,
					(after) =>
						Effect.map(
							reader.query({ commission_rules: { ...req.commission_rules, after } }),
							(p) => p.commission_rules
						),
					() =>
						Effect.map(
							reader.query({ commission_rules: req.commission_rules }),
							(p) => p.commission_rules
						)
				),
				reportPages(
					first.warehouses,
					(after) =>
						Effect.map(
							reader.query({ warehouses: { ...req.warehouses, after } }),
							(p) => p.warehouses
						),
					() => Effect.map(reader.query({ warehouses: req.warehouses }), (p) => p.warehouses)
				)
			],
			{ concurrency: 3 }
		);
		const starts = commissionStarts(rules);
		const activeRules = rules.filter((r) => r.active);
		const orders = all.filter(
			(o) =>
				!o.commission_payouts.length &&
				!beforeCommissionPlan(o, starts) &&
				(o.status === 'draft' || (o.kingdee?.fid && o.kingdee.status !== 'void'))
		);
		const floors = yield* orderFloors(reader, orders, warehouses, req.orders.limit);
		return orders.map((o) =>
			orderEstimate(
				o.status === 'draft'
					? { ...o, commission: commissionRule(activeRules, o.currency, o.ordered_on) }
					: o,
				{ floors, warehouses }
			)
		);
	});
