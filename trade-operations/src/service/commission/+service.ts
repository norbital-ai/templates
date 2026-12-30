// Pure zero-runtime-dep commission rule selection, non-overlap timeline, proration, line/receipt calculation, run reconciliation, and rollup service.
import {
	DECIMAL_ZERO,
	PlainDate,
	absDecimal,
	addDecimal,
	cmpDecimal,
	divDecimal,
	formatDecimalFixed,
	formatDecimalPlain,
	minDecimal,
	mulDecimal,
	negDecimal,
	parseDecimal,
	parseDecimalUnsafe,
	roundDecimal,
	subDecimal,
	type Decimal,
	type Id,
	type ScaledDecimal
} from '@norbital-ai/fuselage/pure';
import type { QueryRow, Row } from '@norbital-ai/fuselage';
import { floorFor, floorNetInUnit, type Floor } from '../commercial/+service.js';
import { endOfMonth, firstOfMonth } from '../period/+service.js';
import { currencyDigits, unitRatio } from '../quantities/+service.js';

export const DEFAULT_COMMISSION_EXPRESSION =
	'basis_quantity * (rule.fixed_rate + max(spread, 0) * rule.spread_pct / 100)';

const PAID_WITHIN_DAYS = 30;
const compareAscii = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/**
 * What each receipt or refund of an invoice line earns of `full`, the commission on the whole line, in the order
 * Kingdee matched them. A refund takes back what was earned; money beyond the line earns nothing. What is earned so
 * far is rounded and the part before it taken off, so that splitting a receipt never loses a cent or pays one twice.
 */
export function receiptPortions(
	full: Decimal | ScaledDecimal,
	gross: string,
	receipts: readonly string[],
	scale: number
): readonly ScaledDecimal[] {
	const fullDec = typeof full === 'string' ? parseDecimalUnsafe(full) : full;
	const total = parseDecimalUnsafe(gross);
	if (cmpDecimal(total, DECIMAL_ZERO) === 0) return receipts.map(() => DECIMAL_ZERO);
	const size = absDecimal(total);
	const negativeTotal = cmpDecimal(total, DECIMAL_ZERO) < 0;
	const earned = (cash: ScaledDecimal): ScaledDecimal => {
		const settled = negativeTotal ? negDecimal(cash) : cash;
		if (cmpDecimal(settled, DECIMAL_ZERO) <= 0) return DECIMAL_ZERO;
		return (
			divDecimal(mulDecimal(fullDec, minDecimal(settled, size)), size, scale, 'half-from-zero') ??
			DECIMAL_ZERO
		);
	};
	let cash: ScaledDecimal = DECIMAL_ZERO;
	return receipts.map((amount) => {
		const before = earned(cash);
		cash = addDecimal(cash, parseDecimalUnsafe(amount));
		return roundDecimal(subDecimal(earned(cash), before), scale, 'half-from-zero');
	});
}

export type CommissionRule = Pick<
	Row<'commission_rules'>,
	| 'currency'
	| 'effective_on'
	| 'active'
	| 'eligibility_expression'
	| 'amount_expression'
	| 'parameters'
	| 'basis_unit'
	| 'fixed_rate'
	| 'spread_pct'
	| 'paid_by'
> & { readonly effective_until?: PlainDate | null };

export const commissionRule = (
	rules: readonly CommissionRule[],
	{ currency, ordered_on }: Pick<Row<'orders'>, 'currency' | 'ordered_on'>
) =>
	rules
		.filter((r) => {
			const until = r.effective_until ?? null;
			return (
				r.active &&
				r.currency === currency &&
				r.effective_on <= ordered_on &&
				(until === null || ordered_on <= until)
			);
		})
		.toSorted((a, b) => compareAscii(b.effective_on, a.effective_on))[0];

export const inCommissionGap = (
	rules: readonly Pick<
		CommissionRule,
		'currency' | 'effective_on' | 'effective_until' | 'active'
	>[],
	{ currency, ordered_on }: Pick<Row<'orders'>, 'currency' | 'ordered_on'>
) => {
	const active = rules.filter((r) => r.active && r.currency === currency);
	if (active.length === 0) return false;
	const earliest = active.map((r) => r.effective_on).toSorted(compareAscii)[0];
	if (!earliest || ordered_on < earliest) return false;
	return !active.some((r) => {
		const until = r.effective_until ?? null;
		return r.effective_on <= ordered_on && (until === null || ordered_on <= until);
	});
};

export const commissionVersions = <
	R extends Pick<CommissionRule, 'effective_on' | 'effective_until' | 'active'>
>(
	rules: readonly R[],
	today: PlainDate
) => {
	const ordered = rules.toSorted((a, b) => compareAscii(b.effective_on, a.effective_on));
	let nextActiveStart: PlainDate | null = null;
	return ordered.map((rule) => {
		const explicitUntil = rule.effective_until ?? null;
		const implicitUntil =
			explicitUntil === null && nextActiveStart !== null
				? PlainDate.addDays(nextActiveStart, -1)
				: explicitUntil;
		if (rule.active) nextActiveStart = rule.effective_on;
		return {
			rule,
			until: implicitUntil,
			state: !rule.active
				? ('off' as const)
				: rule.effective_on > today
					? ('upcoming' as const)
					: implicitUntil !== null && implicitUntil < today
						? ('ended' as const)
						: ('in_force' as const)
		};
	});
};

export type DatedCommissionRule = Pick<
	Row<'commission_rules'>,
	'id' | 'currency' | 'effective_on' | 'effective_until' | 'active'
>;

export type OverlapFault =
	| { readonly kind: 'date_order'; readonly ruleId: string }
	| {
			readonly kind: 'overlap';
			readonly ruleId: string;
			readonly from: PlainDate;
			readonly to: string;
			readonly other: PlainDate;
	  };

export function findCommissionRuleFault(
	rules: readonly DatedCommissionRule[]
): OverlapFault | null {
	for (const rule of rules) {
		if (rule.effective_until !== null && rule.effective_until < rule.effective_on) {
			return { kind: 'date_order', ruleId: rule.id };
		}
	}
	const byCurrency = new Map<string, DatedCommissionRule[]>();
	for (const r of rules) {
		if (!r.active) continue;
		const list = byCurrency.get(r.currency);
		if (list) list.push(r);
		else byCurrency.set(r.currency, [r]);
	}
	for (const group of byCurrency.values()) {
		const sorted = group.toSorted(
			(a, b) => compareAscii(a.effective_on, b.effective_on) || compareAscii(a.id, b.id)
		);
		for (let i = 1; i < sorted.length; i++) {
			const prev = sorted[i - 1];
			const curr = sorted[i];
			if (!prev || !curr) continue;
			if (prev.effective_until === null || prev.effective_until >= curr.effective_on) {
				return {
					kind: 'overlap',
					ruleId: curr.id,
					from: prev.effective_on,
					to: prev.effective_until ?? '∞',
					other: curr.effective_on
				};
			}
		}
	}
	return null;
}

export type CommissionTimelineEntry<
	R extends Pick<DatedCommissionRule, 'id' | 'effective_on' | 'effective_until' | 'active'>
> =
	| {
			readonly kind: 'rule';
			readonly rule: R;
			readonly from: PlainDate;
			readonly until: PlainDate | null;
			readonly state: 'in_force' | 'upcoming' | 'ended' | 'off';
	  }
	| {
			readonly kind: 'gap';
			readonly key: string;
			readonly from: PlainDate;
			readonly until: PlainDate | null;
			readonly days: number | null;
			readonly current: boolean;
	  };

export function commissionTimeline<
	R extends Pick<DatedCommissionRule, 'id' | 'effective_on' | 'effective_until' | 'active'>
>(rules: readonly R[], today: PlainDate): readonly CommissionTimelineEntry<R>[] {
	const activeAsc = rules
		.filter((r) => r.active)
		.toSorted((a, b) => compareAscii(a.effective_on, b.effective_on) || compareAscii(a.id, b.id));
	const inactive = rules
		.filter((r) => !r.active)
		.toSorted((a, b) => compareAscii(b.effective_on, a.effective_on) || compareAscii(b.id, a.id));

	const chrono: CommissionTimelineEntry<R>[] = [];
	for (let i = 0; i < activeAsc.length; i++) {
		const rule = activeAsc[i];
		if (!rule) continue;
		const until = rule.effective_until;
		const state =
			rule.effective_on > today
				? ('upcoming' as const)
				: until !== null && until < today
					? ('ended' as const)
					: ('in_force' as const);
		chrono.push({ kind: 'rule', rule, from: rule.effective_on, until, state });

		const next = activeAsc[i + 1];
		if (next && until !== null) {
			const gapFrom = PlainDate.addDays(until, 1);
			if (gapFrom < next.effective_on) {
				const gapUntil = PlainDate.addDays(next.effective_on, -1);
				chrono.push({
					kind: 'gap',
					key: `gap:${gapFrom}:${gapUntil}`,
					from: gapFrom,
					until: gapUntil,
					days: PlainDate.diffDays(gapUntil, gapFrom) + 1,
					current: gapFrom <= today && today <= gapUntil
				});
			}
		}
	}

	const latest = activeAsc.at(-1);
	if (latest && latest.effective_until !== null && latest.effective_until < today) {
		const gapFrom = PlainDate.addDays(latest.effective_until, 1);
		chrono.push({
			kind: 'gap',
			key: `gap:${gapFrom}:open`,
			from: gapFrom,
			until: null,
			days: PlainDate.diffDays(today, gapFrom) + 1,
			current: true
		});
	}

	const newestFirst = chrono.toReversed();
	return [
		...newestFirst,
		...inactive.map((rule): CommissionTimelineEntry<R> => ({
			kind: 'rule',
			rule,
			from: rule.effective_on,
			until: rule.effective_until,
			state: 'off'
		}))
	];
}

export function beforeCommissionPlan(
	order: { readonly currency: string; readonly ordered_on: PlainDate },
	rules: readonly Pick<CommissionRule, 'currency' | 'effective_on'>[]
) {
	const own = rules.filter(({ currency }) => currency === order.currency);
	return own.length > 0 && own.every(({ effective_on }) => order.ordered_on < effective_on);
}

export const lastDayToPay = (
	{ paid_by }: Pick<CommissionRule, 'paid_by'>,
	invoice: { readonly issued_on: PlainDate; readonly due_on: PlainDate | null }
): PlainDate | null =>
	paid_by === 'thirty_days'
		? PlainDate.addDays(invoice.issued_on, PAID_WITHIN_DAYS)
		: invoice.due_on;

export const invoiceOf = (subject: string) => subject.split(':').slice(0, 2).join(':');

export type CommissionSummaryInput = {
	readonly owner: Id<'sys_user'>;
	readonly currency: Row<'orders'>['currency'];
	readonly status: 'earned' | 'ineligible' | 'unresolved';
	readonly subject: string;
	readonly order: Id<'orders'>;
	readonly reference: string;
	readonly amount: string | null;
};

export type CommissionRow = {
	readonly $id: string;
	readonly owner_name: string;
	readonly currency: string;
	readonly invoices: number;
	readonly amount: string;
	readonly unresolved: number;
};

export function commissionTotals<L extends CommissionSummaryInput>(receipts: readonly L[]) {
	const groups = new Map<string, L[]>();
	for (const r of receipts) {
		const k = JSON.stringify([r.owner, r.currency]);
		const list = groups.get(k);
		if (list) list.push(r);
		else groups.set(k, [r]);
	}
	return [...groups].flatMap(([key, lines]) => {
		const [first] = lines;
		if (!first) return [];
		const count = (values: readonly string[]) => new Set(values).size;
		let total: ScaledDecimal = DECIMAL_ZERO;
		const paidInvoices: string[] = [];
		for (const { amount, order, reference } of lines) {
			const earned = parseDecimalUnsafe(amount ?? '0');
			if (cmpDecimal(earned, DECIMAL_ZERO) !== 0) {
				total = addDecimal(total, earned);
				paidInvoices.push(`${order}:${reference}`);
			}
		}
		return [
			{
				key,
				owner: first.owner,
				currency: first.currency,
				invoices: count(paidInvoices),
				amount: formatDecimalFixed(total, currencyDigits(first.currency)),
				unresolved: count(
					lines.flatMap(({ status, subject }) => (status === 'unresolved' ? [subject] : []))
				)
			}
		];
	});
}

export function commissionRows(
	receipts: readonly CommissionSummaryInput[],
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
			amount,
			unresolved
		}))
		.sort(
			(a, b) => compareAscii(a.owner_name, b.owner_name) || compareAscii(a.currency, b.currency)
		);
}

// ── Commission expression math, order-line calculation, monthly receipts, and run settlement ──

export type CommissionFacts = {
	readonly quantity: string;
	readonly net: string;
	readonly floor_net: string | null;
	readonly factor: string | null;
	readonly product_code: string;
	readonly product_name: string;
	readonly unit: string;
	readonly currency: string;
	readonly ordered_on: string;
	readonly party_code: string;
	readonly fixed_rate: string;
	readonly spread_pct: string;
	readonly parameters: readonly {
		readonly name: string;
		readonly value: string;
	}[];
};

export type CommissionEvalResult =
	| { readonly ok: true; readonly eligible: boolean; readonly amount: ScaledDecimal }
	| {
			readonly ok: false;
			readonly phase: 'eligibility_compile' | 'eligibility_eval' | 'amount_compile' | 'amount_eval';
			readonly error: string;
	  };

export type CommissionEvaluator = (
	eligibility: string,
	amount: string,
	facts: CommissionFacts
) => CommissionEvalResult;

/** Validates commission expression source length before CEL compilation. */
export const commissionExpressionLengthFault = (source: string): string | null =>
	source.trim() === '' || source.length > 8000
		? 'A commission expression must have 1–8000 characters.'
		: null;

/** Computes `quantity * factor` in basis units when `factor > 0`. */
export function computeBasisQuantity(
	quantity: string,
	factor: string | null
): ScaledDecimal | null {
	if (!factor) return null;
	const f = parseDecimalUnsafe(factor);
	if (cmpDecimal(f, DECIMAL_ZERO) <= 0) return null;
	return mulDecimal(parseDecimalUnsafe(quantity), f);
}

/** Computes net spread per basis unit: `((net / quantity) - floor_net) / factor` at `scale`. */
export function computeCommissionSpread(
	net: string,
	quantity: string,
	floorNet: string | null,
	factor: string | null,
	scale: number
): ScaledDecimal | null {
	if (floorNet === null || !factor) return null;
	const qty = parseDecimalUnsafe(quantity);
	const fac = parseDecimalUnsafe(factor);
	if (cmpDecimal(fac, DECIMAL_ZERO) <= 0 || cmpDecimal(qty, DECIMAL_ZERO) <= 0) return null;
	const unitNet = divDecimal(parseDecimalUnsafe(net), qty, 18, 'half-from-zero');
	if (unitNet === undefined) return null;
	const diff = subDecimal(unitNet, parseDecimalUnsafe(floorNet));
	return divDecimal(diff, fac, scale, 'half-from-zero') ?? null;
}

/** A sales order as commission is counted from it. */
export type ReportOrder = Pick<
	Row<'orders'>,
	'id' | 'number' | 'direction' | 'linked' | 'owner' | 'warehouse' | 'currency' | 'ordered_on'
> &
	Partial<Pick<Row<'orders'>, 'kingdee'>> & {
		readonly party: Pick<Row<'parties'>, 'external_code'> | null;
		readonly lines: readonly Pick<
			Row<'order_lines'>,
			'id' | 'product' | 'product_code' | 'product_name' | 'unit' | 'quantity' | 'net' | 'floor_net'
		>[];
	};

/** What commission is counted with, whatever was sold: every rule, and the minimum prices with where they hold. */
export type CommissionBook = {
	readonly rules: readonly CommissionRule[];
	readonly floors: readonly Floor[];
	readonly warehouses: readonly Pick<Row<'warehouses'>, 'id' | 'group_code'>[];
};

/** An invoice line of a sale, as commission reads it. */
export type CommissionFact = Pick<
	Row<'trade_lines'>,
	| 'id'
	| 'order'
	| 'order_line'
	| 'reference'
	| 'dated_on'
	| 'unit'
	| 'quantity'
	| 'currency'
	| 'net'
>;

const sameUnit = (a: string, b: string) => {
	if (a === b) return true;
	if (a.normalize('NFKC').trim().toLowerCase() === b.normalize('NFKC').trim().toLowerCase())
		return true;
	const ratio = unitRatio(a, b);
	return ratio !== null && cmpDecimal(ratio, { value: 1n, scale: 0 }) === 0;
};

/** Commission per line of a confirmed sales order: its quoted lines, or the `actual` source facts against them. */
export function commissionLines(
	order: ReportOrder,
	book: CommissionBook,
	evaluate: CommissionEvaluator,
	actual?: readonly CommissionFact[]
) {
	if (order.direction !== 'sales' || !order.linked) return [];
	const rule = commissionRule(book.rules, order);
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
			floor_net: null,
			spread: null,
			amount: null
		};
		if (
			!line ||
			(fact &&
				(fact.net === null || !sameUnit(fact.unit, line.unit) || fact.currency !== order.currency))
		)
			return { ...base, reason: 'expression_error' as const };
		if (!rule) {
			return inCommissionGap(book.rules, order)
				? { ...base, amount: DECIMAL_ZERO, reason: 'no_rule_gap' as const }
				: { ...base, reason: 'rule_missing' as const };
		}
		const quantity = fact
			? formatDecimalPlain(absDecimal(parseDecimalUnsafe(fact.quantity)))
			: line.quantity;
		const factNet = fact?.net;
		if (fact && factNet == null) return { ...base, reason: 'expression_error' as const };
		const net =
			factNet == null ? line.net : formatDecimalPlain(absDecimal(parseDecimalUnsafe(factNet)));
		const groupCode = book.warehouses.find((w) => w.id === order.warehouse)?.group_code;
		const floor = floorFor(order, groupCode, line, book.floors);
		const floorNet = floor ? floorNetInUnit(floor, line.unit) : null;
		const parameters = rule.parameters ?? [];
		if (
			[quantity, net, rule.fixed_rate, rule.spread_pct, ...parameters.map((p) => p.value)].some(
				(value) => parseDecimal(value) === undefined
			) ||
			(floorNet !== null && parseDecimal(floorNet) === undefined)
		)
			return { ...base, reason: 'expression_error' as const };
		const ratio = rule.basis_unit ? unitRatio(line.unit, rule.basis_unit) : null;
		const factor = ratio && cmpDecimal(ratio, DECIMAL_ZERO) > 0 ? formatDecimalPlain(ratio) : null;
		const evaluated = evaluate(rule.eligibility_expression, rule.amount_expression, {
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
		if (!evaluated.ok) {
			const isDefaultExpr = rule.amount_expression === DEFAULT_COMMISSION_EXPRESSION;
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
		const spread = computeCommissionSpread(net, quantity, floorNet, factor, 8);
		const negative =
			fact !== undefined &&
			(cmpDecimal(parseDecimalUnsafe(fact.quantity), DECIMAL_ZERO) < 0 ||
				(fact.net !== null && cmpDecimal(parseDecimalUnsafe(fact.net), DECIMAL_ZERO) < 0));
		const digits = currencyDigits(order.currency);
		const full = roundDecimal(
			negative ? negDecimal(evaluated.amount) : evaluated.amount,
			digits,
			'half-from-zero'
		);
		return {
			...base,
			floor_net: floorNet,
			spread,
			amount: full,
			reason: evaluated.eligible ? ('resolved' as const) : ('ineligible' as const)
		};
	});
}

export type CommissionInvoice = Pick<
	Row<'transactions'>,
	'id' | 'order' | 'erp_id' | 'reference' | 'currency' | 'employee' | 'due_on'
>;

export type CommissionPayment = Pick<
	Row<'source_payments'>,
	| 'id'
	| 'order'
	| 'invoice'
	| 'allocations'
	| 'kind'
	| 'reference'
	| 'amount'
	| 'settled_on'
	| 'received_on'
	| 'active'
>;

export type CommissionTradeFact = CommissionFact &
	Pick<Row<'trade_lines'>, 'external_code' | 'tax'>;

type CommissionReason =
	| Exclude<
			ReturnType<typeof commissionLines>[number]['reason'],
			'resolved' | 'ineligible' | 'no_rule_gap'
	  >
	| 'owner_unverified'
	| 'paid_late'
	| 'no_rule_gap'
	| 'due_missing'
	| 'not_eligible'
	| 'receipt_unmatched';

export type CommissionLine = {
	readonly owner: Id<'sys_user'>;
	readonly currency: Row<'orders'>['currency'];
	readonly period: PlainDate;
	readonly status: 'earned' | 'ineligible' | 'unresolved';
	readonly reason: CommissionReason | null;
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
	readonly due_on: PlainDate | null;
	readonly received_on: PlainDate;
	readonly days_to_pay: number | null;
	readonly received: string;
	readonly amount: string | null;
};

export type CommissionInput = {
	readonly invoices: readonly CommissionInvoice[];
	readonly payments: readonly CommissionPayment[];
	readonly facts: readonly CommissionTradeFact[];
	readonly orders: readonly ReportOrder[];
	readonly sellers: ReadonlyMap<string, Id<'sys_user'>>;
	readonly book: CommissionBook;
};

export type MonthCommission = {
	readonly receipts: readonly CommissionLine[];
	readonly rows: readonly CommissionRow[];
};

const paidInTime = (
	payment: Pick<CommissionPayment, 'settled_on' | 'received_on'>,
	due_on: PlainDate
): boolean => (payment.received_on ?? payment.settled_on) <= due_on;

const earns = (order: ReportOrder, book: CommissionBook) =>
	Boolean(
		order.direction === 'sales' &&
		order.linked &&
		order.kingdee?.fid &&
		order.kingdee.status !== 'void' &&
		!beforeCommissionPlan(order, book.rules)
	);

const UNKNOWN_COMMISSION_LINE = {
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

/** Validates that a payment's line allocations reconcile cleanly to invoice trade-line gross amounts. */
export function settledLines(
	invoice: CommissionInvoice,
	bill: string,
	payment: CommissionPayment,
	facts: ReadonlyMap<string, CommissionTradeFact>
) {
	if (invoice.order !== payment.order || !payment.allocations?.length) return null;
	let allocated: ScaledDecimal = DECIMAL_ZERO;
	for (const entry of payment.allocations)
		allocated = addDecimal(allocated, parseDecimalUnsafe(entry.amount));
	if (cmpDecimal(allocated, parseDecimalUnsafe(payment.amount)) !== 0) return null;
	const settled: {
		readonly fact: CommissionTradeFact;
		readonly amount: string;
		readonly gross: string;
	}[] = [];
	for (const { line, gross, amount } of payment.allocations) {
		const fact = facts.get(`${invoice.order}:${line}`);
		if (
			!fact ||
			invoiceOf(line) !== bill ||
			fact.net === null ||
			fact.tax === null ||
			fact.currency !== invoice.currency ||
			cmpDecimal(
				parseDecimalUnsafe(gross),
				addDecimal(parseDecimalUnsafe(fact.net), parseDecimalUnsafe(fact.tax))
			) !== 0
		)
			return null;
		settled.push({ fact, amount, gross });
	}
	return settled;
}

/** Computes monthly commission lines across invoices, matched payments, and invoice trade facts. */
export function commissionReceipts(
	input: CommissionInput,
	evaluate: CommissionEvaluator
): readonly CommissionLine[] {
	const orders = new Map(input.orders.map((order) => [order.id, order]));
	const facts = new Map(input.facts.map((fact) => [`${fact.order}:${fact.external_code}`, fact]));
	const matched = new Map<string | null, CommissionPayment[]>();
	for (const payment of input.payments) {
		const list = matched.get(payment.invoice);
		if (list) list.push(payment);
		else matched.set(payment.invoice, [payment]);
	}
	const found: CommissionLine[] = [];
	for (const invoice of input.invoices) {
		const order = orders.get(invoice.order);
		if (!order || !earns(order, input.book)) continue;
		const bill = invoiceOf(invoice.erp_id);
		const rule = commissionRule(input.book.rules, order);
		const seller = invoice.employee ? input.sellers.get(invoice.employee) : undefined;
		const byLine = new Map<
			CommissionTradeFact,
			{ readonly payment: CommissionPayment; readonly amount: string; readonly gross: string }[]
		>();
		const said = (payment: CommissionPayment, received: string) => ({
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
			(a, b) => compareAscii(a.settled_on, b.settled_on) || compareAscii(a.id, b.id)
		)) {
			const settles = settledLines(invoice, bill, payment, facts);
			fits &&= settles !== null;
			if (!fits || settles === null) {
				found.push({
					...said(payment, payment.amount),
					...UNKNOWN_COMMISSION_LINE,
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
				days_to_pay: PlainDate.diffDays(payment.received_on ?? payment.settled_on, fact.dated_on)
			});
			const [priced] =
				fact.order_line === null ? [] : commissionLines(order, input.book, evaluate, [fact]);
			const worked = {
				product: priced?.product || null,
				floor_net: priced?.floor_net ?? null,
				spread: priced?.spread ? formatDecimalFixed(priced.spread, 8) : null,
				basis_unit: priced?.basis_unit || null
			};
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
				if (rule === undefined && inCommissionGap(input.book.rules, order)) {
					found.push({
						...told(part),
						...worked,
						status: 'ineligible',
						reason: 'no_rule_gap',
						amount: formatDecimalFixed(DECIMAL_ZERO, digits)
					});
					continue;
				}
				const at = inTime.indexOf(part);
				if (at < 0)
					found.push({
						...told(part),
						...worked,
						status: 'ineligible',
						reason: 'paid_late',
						amount: formatDecimalFixed(DECIMAL_ZERO, digits)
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
						amount: formatDecimalFixed(portions[at] ?? DECIMAL_ZERO, digits)
					});
			}
		}
	}
	return found;
}

/** Query filter for matched receipt/refund payments settled within a commission month. */
export const matchedPaymentsWhere = (period: PlainDate) => ({
	active: { eq: true },
	kind: { in: ['receipt', 'refund'] as const },
	invoice: { is_null: false },
	settled_on: {
		gte: period,
		lte: endOfMonth(period)
	},
	order: { is: { direction: { eq: 'sales' as const }, linked: { eq: true } } }
});

/** Resolves unambiguous Kingdee employee code -> workspace member id mappings from user profiles. */
export const sellersOf = (
	profiles: readonly QueryRow<'user_profiles', 'employees'>[]
): ReadonlyMap<string, Id<'sys_user'>> => {
	const grouped = new Map<string | null, QueryRow<'user_profiles', 'employees'>[]>();
	for (const profile of profiles) {
		const list = grouped.get(profile.kingdee_employee_id);
		if (list) list.push(profile);
		else grouped.set(profile.kingdee_employee_id, [profile]);
	}
	return new Map(
		[...grouped].flatMap(([employee, claims]) => {
			const members = claims.flatMap(({ user_id }) => user_id ?? []);
			const active = members.filter((member) => member.active);
			const [member, ...others] = active.length > 0 ? active : members;
			return employee !== null && member && others.length === 0
				? [[employee, member.id] as const]
				: [];
		})
	);
};

/** Computes the product/currency/group_code/latest-date query scope for reading commission floors. */
export function orderFloorScope(
	orders: readonly ReportOrder[],
	warehouses: CommissionBook['warehouses']
): {
	readonly products: readonly Id<'products'>[];
	readonly currencies: readonly Row<'orders'>['currency'][];
	readonly groups: readonly string[];
	readonly latest: PlainDate;
} | null {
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
		.reduce<PlainDate | null>((on, next) => (on === null || next > on ? next : on), null);
	if (latest === null || groups.length === 0) return null;
	return { products, currencies, groups, latest };
}

/** Validates a write batch of commission rules merged over existing rows, returning the first fault + offending row index. */
export function validateCommissionRuleBatch(
	existing: readonly DatedCommissionRule[],
	batch: readonly { readonly row: number; readonly rule: DatedCommissionRule }[]
): { readonly row: number; readonly fault: OverlapFault } | null {
	for (const { row, rule } of batch) {
		if (rule.effective_until !== null && rule.effective_until < rule.effective_on) {
			return { row, fault: { kind: 'date_order', ruleId: rule.id } };
		}
	}
	const byId = new Map<string, DatedCommissionRule>(existing.map((r) => [r.id, r]));
	const rowOfId = new Map<string, number>();
	for (const { row, rule } of batch) {
		byId.set(rule.id, rule);
		rowOfId.set(rule.id, row);
	}
	const fault = findCommissionRuleFault([...byId.values()]);
	if (fault === null) return null;
	return { row: rowOfId.get(fault.ruleId) ?? batch[0]?.row ?? 0, fault };
}

// ── Commission run reconciliation & statement settlement (former `commission-run.ts`) ──

export type RunLine = Omit<
	Row<'commission_lines'>,
	'id' | 'statement' | 'revision' | `created_${string}` | `updated_${string}` | `fus_${string}`
>;

/** What a run's line says; the rest of its record is where and when it is kept. */
export const runLineFields = [
	'status',
	'period',
	'subject',
	'reason',
	'order',
	'reference',
	'invoiced_on',
	'product',
	'quantity',
	'unit',
	'currency',
	'floor_net',
	'spread',
	'basis_unit',
	'receipt',
	'due_on',
	'received_on',
	'days_to_pay',
	'received',
	'paid_before',
	'amount'
] as const satisfies readonly (keyof RunLine)[];

const RUN_FIGURES: ReadonlySet<string> = new Set([
	'quantity',
	'floor_net',
	'spread',
	'received',
	'paid_before',
	'amount'
]);

const toldRunLine = (line: RunLine) =>
	JSON.stringify(
		runLineFields.map((name) => {
			const value = line[name];
			return typeof value === 'string' && RUN_FIGURES.has(name)
				? formatDecimalPlain(parseDecimalUnsafe(value))
				: value;
		})
	);

/** Two sets of lines that say the same, whatever their order and however their figures are written. */
export const sameLines = (kept: readonly RunLine[], wanted: readonly RunLine[]) =>
	kept.length === wanted.length &&
	JSON.stringify(kept.map(toldRunLine).toSorted(compareAscii)) ===
		JSON.stringify(wanted.map(toldRunLine).toSorted(compareAscii));

/** A line of a run, and whose statement it is on. */
export type OwnedLine = { readonly owner: Id<'sys_user'>; readonly line: RunLine };

type CommissionOverride = Pick<
	Row<'commission_overrides'>,
	'id' | 'owner' | 'currency' | 'amount' | 'order' | 'reason'
>;

/** What closed runs paid one salesperson for one thing in a month. */
export type Paid = Pick<RunLine, 'subject' | 'currency' | 'order' | 'reference' | 'product'> & {
	readonly owner: Id<'sys_user'>;
	readonly amount: string;
};

const NO_RUN_DETAIL = {
	reason: null,
	invoiced_on: null,
	product: null,
	quantity: null,
	unit: null,
	floor_net: null,
	spread: null,
	basis_unit: null,
	receipt: null,
	due_on: null,
	received_on: null,
	days_to_pay: null,
	received: null,
	paid_before: null
} as const;

const ownedLineOf = ({ owner, ...receipt }: CommissionLine): OwnedLine => ({
	owner,
	line: { ...receipt, paid_before: null }
});

const overrideLine = (period: PlainDate, exception: CommissionOverride): OwnedLine => ({
	owner: exception.owner,
	line: {
		...NO_RUN_DETAIL,
		status: 'adjustment',
		period,
		subject: `override:${exception.id}`,
		order: exception.order,
		reference: exception.reason,
		currency: exception.currency,
		amount: exception.amount
	}
});

/** The month a monthly run pays, line by line: what earned, what came too late, and what cannot be worked out yet. */
export const monthLines = (
	period: PlainDate,
	receipts: readonly CommissionLine[],
	exceptions: readonly CommissionOverride[]
): readonly OwnedLine[] => [
	...receipts.map(ownedLineOf),
	...exceptions.map((exception) => overrideLine(period, exception))
];

/**
 * What a closed month still owes, or was paid too much: what it comes to today less what closed runs paid for it, an
 * invoice line at a time. However often something was corrected, one line carries the difference. An invoice line that
 * cannot be worked out moves no money until it can, and is named again.
 */
export function correctionLines(
	period: PlainDate,
	receipts: readonly CommissionLine[],
	exceptions: readonly CommissionOverride[],
	paid: readonly Paid[]
): readonly OwnedLine[] {
	const unresolved = receipts.filter(({ status }) => status === 'unresolved');
	const waiting = new Set(unresolved.map(({ subject }) => subject));
	const waits = (subject: string) => waiting.has(subject) || waiting.has(invoiceOf(subject));
	const owed = new Map<
		string,
		{
			owner: Id<'sys_user'>;
			line: RunLine;
			due: ScaledDecimal;
			paid: ScaledDecimal;
		}
	>();
	const at = (owner: Id<'sys_user'>, line: RunLine) => {
		const key = JSON.stringify([owner, line.currency, line.subject]);
		const held = owed.get(key) ?? { owner, line, due: DECIMAL_ZERO, paid: DECIMAL_ZERO };
		owed.set(key, held);
		return held;
	};
	for (const { owner, line } of monthLines(period, receipts, exceptions)) {
		if (line.amount === null || waits(line.subject)) continue;
		const held = at(owner, line);
		held.due = addDecimal(held.due, parseDecimalUnsafe(line.amount));
	}
	for (const { owner, amount, ...before } of paid) {
		if (waits(before.subject)) continue;
		const held = at(owner, { ...NO_RUN_DETAIL, ...before, status: 'adjustment', period, amount });
		held.paid = addDecimal(held.paid, parseDecimalUnsafe(amount));
	}
	return [
		...unresolved.map(ownedLineOf),
		...[...owed.values()].flatMap(({ owner, line, due, paid: paidSum }) => {
			const difference = subDecimal(due, paidSum);
			if (cmpDecimal(difference, DECIMAL_ZERO) === 0) return [];
			const digits = currencyDigits(line.currency);
			return [
				{
					owner,
					line: {
						...line,
						status: 'adjustment' as const,
						reason: null,
						receipt: null,
						due_on: null,
						received_on: null,
						days_to_pay: null,
						received: null,
						paid_before: formatDecimalFixed(paidSum, digits),
						amount: formatDecimalFixed(difference, digits)
					}
				}
			];
		})
	];
}

/** What a statement comes to. It never pays less than nothing: what is left is taken from the next run, or from someone who has left, outside it. */
export function settled(
	statement: Pick<
		Row<'commission_statements'>,
		'currency' | 'earned' | 'adjustments' | 'carried_in'
	>,
	active: boolean
) {
	const digits = currencyDigits(statement.currency);
	const balance = addDecimal(
		addDecimal(parseDecimalUnsafe(statement.earned), parseDecimalUnsafe(statement.adjustments)),
		parseDecimalUnsafe(statement.carried_in)
	);
	const owes = cmpDecimal(balance, DECIMAL_ZERO) < 0;
	const said = (amount: ScaledDecimal) => formatDecimalFixed(amount, digits);
	return {
		amount: said(owes ? DECIMAL_ZERO : balance),
		carried_out: said(owes && active ? balance : DECIMAL_ZERO),
		to_recover: said(owes && !active ? negDecimal(balance) : DECIMAL_ZERO)
	};
}

export type CommissionRunSummary = Pick<
	QueryRow<'commission_runs', 'row'>,
	'kind' | 'status' | 'period'
> & {
	readonly $approval?: unknown;
};

export type CommissionRunRefusalKey =
	| 'errors.commission_draft_open'
	| 'errors.commission_month_open'
	| 'errors.commission_first_month'
	| 'errors.commission_none_closed';

export type CommissionRunPlan<R extends CommissionRunSummary> =
	| { readonly kind: 'noop' }
	| { readonly kind: 'defer_catch_up' }
	| {
			readonly kind: 'work';
			readonly run: R;
			readonly from: PlainDate;
			readonly restartFrom: PlainDate;
	  }
	| { readonly kind: 'refuse'; readonly key: CommissionRunRefusalKey }
	| {
			readonly kind: 'create';
			readonly period: PlainDate;
			readonly firstStep: PlainDate;
	  };

/**
 * Pure trigger planner for `commission_run`:
 * - System triggers resume an open run (deferring while waiting on approval, no-oping when all runs are closed).
 * - Manual starts refuse if any run is still open, step monthly runs strictly +1 month after the last closed monthly
 *   run (or the supplied first month) without opening a current/future month, and keep off-cycle runs on the last
 *   closed monthly period.
 */
export function planCommissionRunTrigger<R extends CommissionRunSummary>(input: {
	readonly runs: readonly R[];
	readonly isSystem: boolean;
	readonly kind: 'monthly' | 'off_cycle';
	readonly month: PlainDate | null | undefined;
	readonly step: PlainDate | null | undefined;
	readonly today: PlainDate;
}): CommissionRunPlan<R> {
	const { runs, isSystem, kind, month, step, today } = input;
	const first = runs.find((r) => r.kind === 'monthly' && r.status === 'closed');
	if (isSystem) {
		const run = runs.find((r) => r.status !== 'closed');
		if (!run) return { kind: 'noop' };
		if (run.$approval) return { kind: 'defer_catch_up' };
		const restartFrom = first?.period ?? run.period;
		return { kind: 'work', run, from: step ?? restartFrom, restartFrom };
	}
	if (runs.some((r) => r.status !== 'closed'))
		return { kind: 'refuse', key: 'errors.commission_draft_open' };
	let last: PlainDate | undefined;
	for (let i = runs.length - 1; i >= 0; i--) {
		const candidate = runs[i];
		if (candidate && candidate.kind === 'monthly') {
			last = candidate.period;
			break;
		}
	}
	let period = last;
	if (kind === 'monthly') {
		period = last ? firstOfMonth(last, 1) : month ? firstOfMonth(month) : undefined;
		if (period && period >= firstOfMonth(today))
			return { kind: 'refuse', key: 'errors.commission_month_open' };
	}
	if (!period)
		return {
			kind: 'refuse',
			key: kind === 'monthly' ? 'errors.commission_first_month' : 'errors.commission_none_closed'
		};
	return { kind: 'create', period, firstStep: first?.period ?? period };
}

const personCurrencyKey = (owner: string, currency: string) => `${owner}:${currency}`;
const sameMoneyDecimal = (a: string, b: string) =>
	cmpDecimal(parseDecimalUnsafe(a), parseDecimalUnsafe(b)) === 0;

export type StatementSnapshot = Pick<
	Row<'commission_statements'>,
	'id' | 'owner' | 'currency' | 'invoices' | 'earned'
>;

export type HeldCommissionLine = RunLine & {
	readonly statement: { readonly id: Id<'commission_statements'> } | null;
};

export type MonthStatementCreate = {
	readonly owner: Id<'sys_user'>;
	readonly currency: Row<'orders'>['currency'];
	readonly invoices?: number;
	readonly earned?: string;
	readonly lines: readonly RunLine[];
};

export type MonthStatementUpdate<S extends StatementSnapshot, L extends HeldCommissionLine> = {
	readonly target: S;
	readonly set: {
		readonly invoices?: number;
		readonly earned?: string;
		readonly lines: { readonly delete: readonly L[]; readonly create: readonly RunLine[] };
	};
};

/**
 * Pure reconciliation diff for one month of an open commission run:
 * computes the minimal statement `create` and `update` mutations so held lines and own-month earned totals match the
 * computed receipts/overrides (and closed-run paid totals for prior-month corrections). Idempotent when already in sync.
 */
export function diffMonthStatements<
	S extends StatementSnapshot,
	L extends HeldCommissionLine
>(input: {
	readonly own: boolean;
	readonly period: PlainDate;
	readonly receipts: readonly CommissionLine[];
	readonly overrides: readonly CommissionOverride[];
	readonly paid: readonly Paid[];
	readonly statements: readonly S[];
	readonly heldLines: readonly L[];
}): {
	readonly create: readonly MonthStatementCreate[];
	readonly update: readonly MonthStatementUpdate<S, L>[];
} {
	const { own, period, receipts, overrides, paid, statements, heldLines } = input;
	const linesByStatement = new Map<Id<'commission_statements'> | undefined, L[]>();
	for (const line of heldLines) {
		const id = line.statement?.id;
		const list = linesByStatement.get(id);
		if (list) list.push(line);
		else linesByStatement.set(id, [line]);
	}
	const computed = own
		? monthLines(period, receipts, overrides)
		: correctionLines(period, receipts, overrides, paid);
	const wanted = new Map<string, OwnedLine[]>();
	for (const entry of computed) {
		const key = personCurrencyKey(entry.owner, entry.line.currency);
		const list = wanted.get(key);
		if (list) list.push(entry);
		else wanted.set(key, [entry]);
	}
	const kept = new Map(
		statements.map((row) => [personCurrencyKey(row.owner, row.currency), row] as const)
	);
	const earned = new Map(
		own
			? commissionTotals(receipts).map(
					(total) => [personCurrencyKey(total.owner, total.currency), total] as const
				)
			: []
	);
	const create: MonthStatementCreate[] = [];
	const update: MonthStatementUpdate<S, L>[] = [];
	for (const key of new Set([...kept.keys(), ...wanted.keys()])) {
		const statement = kept.get(key);
		const owned = wanted.get(key) ?? [];
		const said = owned.map(({ line }) => line);
		const total = earned.get(key);
		const figures = own
			? {
					invoices: total?.invoices ?? 0,
					earned: total ? total.amount : '0'
				}
			: null;
		const before = statement ? (linesByStatement.get(statement.id) ?? []) : [];
		if (statement === undefined) {
			const [first] = owned;
			if (first)
				create.push({
					owner: first.owner,
					currency: first.line.currency,
					...(figures ?? {}),
					lines: said
				});
		} else if (
			!sameLines(before, said) ||
			(figures &&
				(figures.invoices !== statement.invoices ||
					!sameMoneyDecimal(figures.earned, statement.earned)))
		) {
			update.push({
				target: statement,
				set: { ...(figures ?? {}), lines: { delete: before, create: said } }
			});
		}
	}
	return { create, update };
}
