import { PlainDate, type Id, type ReadAnswer, type Row } from '@norbital-ai/fuselage';
import { BigDecimal, DateTime, Duration, Effect } from 'effect';
import { receiptPortions } from './commission-cash.js';
import { floorFields } from './commercial.js';
import {
	commissionRule,
	commissionRuleFields,
	type CommissionRule
} from './commission-expressions.js';
import { firstOfMonth } from './period.js';
import { currencyDigits, fixedDecimal } from './purchase-listing.js';
import {
	commissionFactFields,
	commissionLines,
	reportFields,
	reportLayers,
	type CommissionBook,
	type CommissionFact,
	type CommissionFloor,
	type ReportOrder
} from './reports/commission.js';
import { readNamed, reportPages, ReportRowsChanged, type ReportReader } from './reports/reader.js';
import { addDays } from './quantities.js';

/** A rule paid by `thirty_days` counts money that arrives within this many days of the invoice. */
const PAID_WITHIN_DAYS = 30;

/**
 * Sold before commission began in its currency: outside it altogether. A rule that was turned off still says when it
 * began. After that, or in a currency with no rule at all, a missing rule is something to put right.
 */
export function beforeCommissionPlan(
	order: Pick<ReportOrder, 'currency' | 'ordered_on'>,
	rules: readonly Pick<CommissionRule, 'currency' | 'effective_on'>[]
) {
	const own = rules.filter(({ currency }) => currency === order.currency);
	return own.length > 0 && own.every(({ effective_on }) => order.ordered_on < effective_on);
}
const invoiceFields = ['order', 'erp_id', 'reference', 'currency', 'employee', 'due_on'] as const;
const paymentFields = [
	'order',
	'invoice',
	'allocations',
	'kind',
	'reference',
	'amount',
	'settled_on',
	'received_on',
	'active'
] as const;
type Invoice = Pick<Row<'transactions'>, 'id' | (typeof invoiceFields)[number]>;
type Payment = Pick<Row<'source_payments'>, 'id' | (typeof paymentFields)[number]>;
type Fact = CommissionFact & Pick<Row<'trade_lines'>, 'external_code' | 'tax'>;

/**
 * The last day money for an invoice still earns, by the rule of its order's day: the day its payment terms make it due,
 * or thirty days after it was issued. `null` while Kingdee has not dated it due.
 */
export const lastDayToPay = (
	{ paid_by }: Pick<CommissionRule, 'paid_by'>,
	invoice: { readonly issued_on: PlainDate; readonly due_on: PlainDate | null }
): PlainDate | null =>
	paid_by === 'thirty_days' ? addDays(invoice.issued_on, PAID_WITHIN_DAYS) : invoice.due_on;
/** The money came in time: by the day it arrived, not the day it was matched to the invoice. */
const paidInTime = (
	payment: Pick<Payment, 'settled_on' | 'received_on'>,
	due_on: PlainDate
): boolean => (payment.received_on ?? payment.settled_on) <= due_on;

/** Why a line earns nothing, or cannot be worked out yet. */
type Reason =
	| Exclude<ReturnType<typeof commissionLines>[number]['reason'], 'resolved' | 'ineligible'>
	| 'owner_unverified'
	| 'paid_late'
	| 'due_missing'
	| 'not_eligible'
	| 'receipt_unmatched';
/** One receipt or refund on one invoice line, in the month Kingdee matched it, and what it earned. */
export type CommissionLine = {
	readonly owner: Id<'sys_user'>;
	readonly currency: Row<'orders'>['currency'];
	/** The first day of the month it counts in. */
	readonly period: PlainDate;
	readonly status: 'earned' | 'ineligible' | 'unresolved';
	readonly reason: Reason | null;
	/** The invoice line, by its Kingdee code; the invoice alone where a receipt does not name its lines. */
	readonly subject: string;
	readonly order: Id<'orders'>;
	readonly reference: string;
	readonly invoiced_on: PlainDate | null;
	readonly product: string | null;
	readonly quantity: string | null;
	readonly unit: string | null;
	readonly floor_net: string | null;
	readonly spread: string | null;
	readonly basis_unit: string | null;
	readonly receipt: string;
	/** The last day money for it earned; `null` while no rule or due date says. */
	readonly due_on: PlainDate | null;
	readonly received_on: PlainDate;
	readonly days_to_pay: number | null;
	readonly received: string;
	/** `null` while it cannot be worked out. */
	readonly amount: string | null;
};
export type CommissionInput = {
	readonly invoices: readonly Invoice[];
	readonly payments: readonly Payment[];
	readonly facts: readonly Fact[];
	/** The orders the money is for: those of the invoice lines, and those whose invoice lines have not arrived. */
	readonly orders: readonly ReportOrder[];
	/** Who each Kingdee employee is here. */
	readonly sellers: ReadonlyMap<string, Id<'sys_user'>>;
	readonly book: CommissionBook;
};
/** The invoice a line of it belongs to, as Kingdee codes both. */
export const invoiceOf = (subject: string) => subject.split(':').slice(0, 2).join(':');
const earns = (order: ReportOrder, book: CommissionBook) =>
	Boolean(
		order.direction === 'sales' &&
		order.linked &&
		order.kingdee?.fid &&
		order.kingdee.status !== 'void' &&
		!beforeCommissionPlan(order, book.rules)
	);

/**
 * Every receipt and refund of these invoices, line by line. It is worked out from what the records say now and nothing
 * else, so the same records always give the same commission. An invoice is its own salesperson's, the one Kingdee has on
 * it: whoever takes the customer or the order over later earns on later invoices. Money that came by the day the rule of
 * the order's day sets earns its share of the line; later money earns nothing; a refund takes its share back whenever it happens. What does not fit yet (a receipt can arrive
 * before the lines it settles) is unresolved from that receipt on, never counted as nothing.
 */
export function commissionReceipts(input: CommissionInput): readonly CommissionLine[] {
	const orders = new Map(input.orders.map((order) => [order.id, order]));
	const facts = new Map(input.facts.map((fact) => [`${fact.order}:${fact.external_code}`, fact]));
	const matched = Map.groupBy(input.payments, (payment) => payment.invoice);
	const found: CommissionLine[] = [];
	for (const invoice of input.invoices) {
		const order = orders.get(invoice.order);
		if (!order || !earns(order, input.book)) continue;
		const bill = invoiceOf(invoice.erp_id);
		const rule = commissionRule(input.book.rules, order);
		const seller = invoice.employee ? input.sellers.get(invoice.employee) : undefined;
		const byLine = new Map<Fact, { payment: Payment; amount: string; gross: string }[]>();
		const said = (payment: Payment, received: string) => ({
			// until it is known whose it is, it is shown to whoever holds the order
			owner: seller ?? order.owner,
			currency: order.currency,
			order: order.id,
			period: firstOfMonth(payment.settled_on),
			receipt: payment.reference,
			received_on: payment.received_on ?? payment.settled_on,
			received
		});
		let fits = true;
		for (const payment of (matched.get(invoice.id) ?? []).toSorted(
			(a, b) => a.settled_on.localeCompare(b.settled_on) || a.id.localeCompare(b.id)
		)) {
			const settles = settledLines(invoice, bill, payment, facts);
			fits &&= settles !== null;
			if (!fits || settles === null) {
				found.push({
					...said(payment, payment.amount),
					...UNKNOWN_LINE,
					status: 'unresolved',
					reason: 'receipt_unmatched',
					subject: bill,
					reference: invoice.reference
				});
				continue;
			}
			for (const { fact, amount, gross } of settles) {
				const parts = byLine.get(fact) ?? [];
				parts.push({ payment, amount, gross });
				byLine.set(fact, parts);
			}
		}
		for (const [fact, parts] of byLine) {
			const due_on =
				rule === undefined
					? null
					: lastDayToPay(rule, { issued_on: fact.dated_on, due_on: invoice.due_on });
			const line = {
				subject: fact.external_code,
				reference: fact.reference,
				invoiced_on: fact.dated_on,
				due_on,
				quantity: fact.quantity,
				unit: fact.unit
			};
			const told = ({ payment, amount }: (typeof parts)[number]) => ({
				...said(payment, amount),
				...line,
				days_to_pay: daysFrom(fact.dated_on, payment.received_on ?? payment.settled_on)
			});
			const [priced] = fact.order_line === null ? [] : commissionLines(order, input.book, [fact]);
			const worked = {
				product: priced?.product || null,
				floor_net: priced?.floor_net ?? null,
				spread: priced?.spread ? BigDecimal.format(priced.spread) : null,
				basis_unit: priced?.basis_unit || null
			};
			// with no day to hold it to, money is neither in time nor late: the line waits
			const inTime = parts.filter(
				({ payment }) => payment.kind === 'refund' || due_on === null || paidInTime(payment, due_on)
			);
			const digits = currencyDigits(order.currency);
			const portions =
				seller === undefined || priced?.amount == null || due_on === null
					? null
					: receiptPortions(
							priced.amount,
							inTime[0]?.gross ?? '0',
							inTime.map(({ amount }) => amount),
							digits
						);
			for (const part of parts) {
				const at = inTime.indexOf(part);
				if (at < 0)
					found.push({
						...told(part),
						...worked,
						status: 'ineligible',
						reason: 'paid_late',
						amount: fixedDecimal(BigDecimal.fromBigInt(0n), digits)
					});
				else if (priced === undefined || portions === null)
					found.push({
						...told(part),
						...worked,
						status: 'unresolved',
						reason:
							seller === undefined
								? 'owner_unverified'
								: priced && priced.reason !== 'resolved' && priced.reason !== 'ineligible'
									? priced.reason
									: priced && due_on === null
										? 'due_missing'
										: 'receipt_unmatched',
						amount: null
					});
				else
					found.push({
						...told(part),
						...worked,
						...(priced.reason === 'ineligible'
							? { status: 'ineligible' as const, reason: 'not_eligible' as const }
							: { status: 'earned' as const, reason: null }),
						amount: fixedDecimal(portions[at] ?? BigDecimal.fromBigInt(0n), digits)
					});
			}
		}
	}
	return found;
}
const daysFrom = (from: PlainDate, to: PlainDate) =>
	Duration.toDays(DateTime.distance(DateTime.makeUnsafe(from), DateTime.makeUnsafe(to)));
const UNKNOWN_LINE = {
	invoiced_on: null,
	due_on: null,
	product: null,
	quantity: null,
	unit: null,
	floor_net: null,
	spread: null,
	basis_unit: null,
	days_to_pay: null,
	amount: null
} as const;
/** The invoice lines a receipt settles, or `null` where it, its invoice and their lines do not fit together. */
function settledLines(
	invoice: Invoice,
	bill: string,
	payment: Payment,
	facts: ReadonlyMap<string, Fact>
) {
	if (invoice.order !== payment.order || !payment.allocations?.length) return null;
	const allocated = BigDecimal.sumAll(
		payment.allocations.map((entry) => BigDecimal.fromStringUnsafe(entry.amount))
	);
	if (!BigDecimal.equals(allocated, BigDecimal.fromStringUnsafe(payment.amount))) return null;
	const settled = [];
	for (const { line, gross, amount } of payment.allocations) {
		const fact = facts.get(`${invoice.order}:${line}`);
		if (
			!fact ||
			invoiceOf(line) !== bill ||
			fact.net === null ||
			fact.tax === null ||
			fact.currency !== invoice.currency ||
			!BigDecimal.equals(
				BigDecimal.fromStringUnsafe(gross),
				BigDecimal.sum(BigDecimal.fromStringUnsafe(fact.net), BigDecimal.fromStringUnsafe(fact.tax))
			)
		)
			return null;
		settled.push({ fact, amount, gross });
	}
	return settled;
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
/** What each salesperson's receipts of a month come to, a currency at a time. Money that earned nothing is in no figure. */
export function commissionTotals<
	L extends Pick<
		CommissionLine,
		'owner' | 'currency' | 'status' | 'subject' | 'order' | 'reference' | 'amount'
	>
>(receipts: readonly L[]) {
	return [
		...Map.groupBy(receipts, ({ owner, currency }) => JSON.stringify([owner, currency]))
	].flatMap(([key, lines]) => {
		const [first] = lines;
		if (!first) return [];
		const count = (values: readonly string[]) => new Set(values).size;
		const paid = lines.flatMap(({ amount, order, reference }) => {
			const earned = BigDecimal.fromStringUnsafe(amount ?? '0');
			return BigDecimal.isZero(earned) ? [] : [{ earned, invoice: `${order}:${reference}` }];
		});
		return [
			{
				key,
				owner: first.owner,
				currency: first.currency,
				invoices: count(paid.map(({ invoice }) => invoice)),
				amount: BigDecimal.sumAll(paid.map(({ earned }) => earned)),
				unresolved: count(
					lines.flatMap(({ status, subject }) => (status === 'unresolved' ? [subject] : []))
				)
			}
		];
	});
}
export function commissionRows(
	receipts: readonly CommissionLine[],
	users: readonly Pick<Row<'sys_user'>, 'id' | 'name'>[]
): readonly CommissionRow[] {
	const names = new Map(users.map((user) => [user.id, user.name]));
	return commissionTotals(receipts)
		.filter(({ invoices, unresolved }) => invoices > 0 || unresolved > 0)
		.map(({ key, owner, currency, invoices, amount, unresolved }) => ({
			$id: key,
			owner_name: names.get(owner) ?? '—',
			currency,
			invoices,
			amount: fixedDecimal(amount, currencyDigits(currency)),
			unresolved
		}))
		.sort(
			(a, b) => a.owner_name.localeCompare(b.owner_name) || a.currency.localeCompare(b.currency)
		);
}

const orderFloors = <E>(
	reader: ReportReader<E>,
	orders: readonly ReportOrder[],
	warehouses: CommissionBook['warehouses'],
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

/** How many rows a read matches, and their latest change. */
const changeMarks = { count: true, max: ['updated_at'] as const } as const;
/**
 * What a month's table starts from: the money matched in it, the orders it is for, the book it is counted with, and
 * what tells that a floor was corrected, which changes a month without another receipt. `limit` is every read's page, an
 * invoice line's with its order and that order's lines.
 */
export const commissionRead = (period: PlainDate, limit = 500) => {
	const through = PlainDate.unsafe(
		DateTime.formatIsoDateUtc(DateTime.endOf(DateTime.makeUnsafe(period), 'month'))
	);
	return {
		pricing_floors: { aggregate: changeMarks },
		commission_rules: { fields: commissionRuleFields, limit },
		user_profiles: {
			output: 'employees' as const,
			where: { kingdee_employee_id: { is_null: false } },
			fields: ['kingdee_employee_id'] as const,
			user_id: { fields: ['active'] as const },
			limit
		},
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
 * What tells a page that a month may have changed: the money matched in it with its orders, and how many payments,
 * invoices, invoice lines and floors there are and their latest change. A receipt can arrive one read before its invoice
 * lines, and a payment matched in another month changes what this month's share is out of.
 */
export const commissionWatch = (period: PlainDate, commercial: boolean) => {
	const { source_payments, pricing_floors } = commissionRead(period, 5000);
	return {
		matched: { source_payments },
		counted: {
			pricing_floors,
			source_payments: {
				where: {
					active: { eq: true },
					kind: { in: ['receipt', 'refund'] as const },
					invoice: { is_null: false }
				},
				aggregate: changeMarks
			},
			transactions: {
				where: { kind: { eq: 'invoice' as const }, status: { eq: 'issued' as const } },
				aggregate: changeMarks
			},
			trade_lines: {
				...(commercial ? { output: 'commercial' as const } : {}),
				where: { direction: { eq: 'sales' as const }, kind: { eq: 'invoice' as const } },
				aggregate: changeMarks
			}
		}
	};
};
/** A month's table, and every receipt and refund matched in it, line by line. */
export type MonthCommission = {
	readonly receipts: readonly CommissionLine[];
	readonly rows: readonly CommissionRow[];
};

/**
 * Who each Kingdee employee is here: the one member who signs in as them, or the one who did until they left. Nobody
 * while two claim the same employee.
 */
const sellersOf = (profiles: ReadAnswer<CommissionRead>['user_profiles']['rows']) =>
	new Map(
		[...Map.groupBy(profiles, (profile) => profile.kingdee_employee_id)].flatMap(
			([employee, claims]) => {
				const members = claims.flatMap(({ user_id }) => user_id ?? []);
				const active = members.filter((member) => member.active);
				const [member, ...others] = active.length > 0 ? active : members;
				return employee !== null && member && others.length === 0
					? [[employee, member.id] as const]
					: [];
			}
		)
	);

/**
 * A month's commission from its first read: everyone's the reader may see, or one salesperson's alone. The order they
 * hold may have invoices from before it was theirs.
 */
export const readCommission = <E>(
	reader: ReportReader<E>,
	request: CommissionRead,
	first: ReadAnswer<CommissionRead>,
	period: PlainDate,
	{ owner }: { readonly owner?: Id<'sys_user'> | null } = {}
) =>
	Effect.gen(function* () {
		const limit = request.source_payments.limit;
		const [rules, profiles, users, warehouses, matched] = yield* Effect.all(
			[
				reportPages(
					first.commission_rules,
					(after) =>
						Effect.map(
							reader.query({ commission_rules: { ...request.commission_rules, after } }),
							(page) => page.commission_rules
						),
					() =>
						Effect.map(
							reader.query({ commission_rules: request.commission_rules }),
							(page) => page.commission_rules
						)
				),
				reportPages(
					first.user_profiles,
					(after) =>
						Effect.map(
							reader.query({ user_profiles: { ...request.user_profiles, after } }),
							(page) => page.user_profiles
						),
					() =>
						Effect.map(
							reader.query({ user_profiles: request.user_profiles }),
							(page) => page.user_profiles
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
			{ concurrency: 5 }
		);
		const ids = [...new Set(matched.flatMap((payment) => payment.invoice ?? []))];
		// an invoice's lines are read by the order its money is for, beside the invoice: what does not fit is left out
		const owing = [...new Set(matched.flatMap((payment) => payment.order?.id ?? []))];
		const [orders, invoices, payments, facts] = yield* Effect.all(
			[
				readNamed(owing, (batch, page) =>
					Effect.map(
						reader.query({
							orders: {
								where: { id: { in: batch } },
								fields: [...reportFields, 'kingdee'] as const,
								...reportLayers,
								limit,
								...page
							}
						}),
						(answer) => answer.orders
					)
				),
				readNamed(ids, (batch, page) =>
					Effect.map(
						reader.query({
							transactions: {
								where: issuedInvoices(batch),
								fields: [...invoiceFields],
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
								fields: [...paymentFields],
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
								where: invoiceLines(batch),
								fields: [...commissionFactFields],
								limit,
								...page
							}
						}),
						(answer) => answer.trade_lines
					)
				)
			],
			{ concurrency: 4 }
		);
		const receipts = commissionReceipts({
			invoices,
			payments,
			facts,
			orders,
			sellers: sellersOf(profiles),
			book: {
				rules,
				warehouses,
				floors: yield* orderFloors(reader, orders, warehouses, limit)
			}
		}).filter((receipt) => receipt.period === period && (!owner || receipt.owner === owner));
		const book: MonthCommission = { receipts, rows: commissionRows(receipts, users) };
		return book;
	});
