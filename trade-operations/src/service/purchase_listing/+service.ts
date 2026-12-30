// Pure zero-runtime-dep purchase expense allocation, payment status derivation, and trade-line display service.
import {
	DECIMAL_ZERO,
	absDecimal,
	addDecimal,
	cmpDecimal,
	divDecimal,
	formatDecimalFixed,
	mulDecimal,
	parseDecimalUnsafe,
	roundDecimal,
	subDecimal,
	type Id,
	type PlainDate,
	type ScaledDecimal
} from '@norbital-ai/fuselage/pure';
import { historyFrom } from '../period/+service.js';
import { currencyDigits, displayUnit, qtyToDisplay, shownPrice } from '../quantities/+service.js';

export type PurchasePaymentStatus = 'uninvoiced' | 'unpaid' | 'partial' | 'paid';

export const purchaseOrderEntries = {
	kind: 'object',
	fields: {
		order_id: { kind: 'text' },
		entry_id: { kind: 'text' },
		order_number: { kind: 'text' },
		ordered_on: { kind: 'date' },
		supplier_id: { kind: 'text', optional: true },
		supplier_name: { kind: 'text', optional: true },
		product_category: { kind: 'text', optional: true },
		product_spec: { kind: 'text', optional: true },
		unit: { kind: 'text', optional: true },
		quantity: { kind: 'text' },
		currency: { kind: 'text', optional: true },
		unit_price: { kind: 'text', optional: true },
		exchange_rate: { kind: 'text', optional: true },
		amount: { kind: 'text', optional: true },
		amount_base: { kind: 'text', optional: true },
		received_qty: { kind: 'text' },
		last_received_on: { kind: 'date', optional: true },
		invoice_numbers: { kind: 'text', optional: true },
		invoiced_on: { kind: 'date', optional: true },
		invoiced_qty: { kind: 'text', optional: true },
		invoice_amount: { kind: 'text', optional: true },
		duty: { kind: 'text', optional: true },
		vat_amount: { kind: 'text', optional: true },
		tax_paid_on: { kind: 'date', optional: true },
		net_amount: { kind: 'text', optional: true },
		settlement: { kind: 'text', optional: true },
		due_on: { kind: 'date', optional: true },
		paid_amount: { kind: 'text', optional: true },
		paid_on: { kind: 'date', optional: true },
		payment_status: {
			kind: 'enum',
			values: ['uninvoiced', 'unpaid', 'partial', 'paid'],
			optional: true
		},
		note: { kind: 'text', optional: true }
	},
	many: true
} as const;

export const purchaseExpenseNotice = {
	kind: 'object',
	fields: {
		unattached_rows: { kind: 'int' },
		unattached_amount: { kind: 'text' },
		before_start_rows: { kind: 'int' },
		before_start_amount: { kind: 'text' }
	}
} as const;

export type ExpenseSharePair = {
	readonly expense_id: string;
	readonly expense_entry_id: string;
	readonly kind: 'duty' | 'import_vat';
	readonly amount: string;
	readonly dated_on?: string | undefined;
	readonly order_id: string;
	readonly entry_id: string;
	readonly weight: string;
};

export type ExpenseLine = {
	readonly expense_id: string;
	readonly expense_entry_id: string;
	readonly group_id: string;
	readonly dated_on: string;
	readonly kind: 'duty' | 'import_vat';
	readonly amount: string;
};

export type HookWeight = {
	readonly group_id: string;
	readonly order_id: string;
	readonly entry_id: string;
	readonly weight: string;
	readonly in_report: boolean;
};

export type RawKingdeeExpenseLine = {
	readonly expense_id: string;
	readonly expense_entry_id: string;
	readonly group_id: string;
	readonly dated_on: string;
	readonly item_code: '002' | '003' | '005';
	readonly amount: string;
	readonly tax_amount: string;
};

/**
 * Splits a Kingdee `ICExpenses` line into exact `duty` (关税) and `import_vat` (进项增值税) components:
 * - `'002'` (`进口增值税`): `FStdTaxAmount -> import_vat`, `FStdAmount - FStdTaxAmount -> duty`.
 * - `'003'` (`进口关税`) and `'005'` (`反倾销税`): full `FStdAmount -> duty`.
 */
export function splitKingdeeExpenseLine(
	raw: RawKingdeeExpenseLine,
	scale = 2
): readonly ExpenseLine[] {
	const total = parseDecimalUnsafe(raw.amount);
	if (raw.item_code === '003' || raw.item_code === '005') {
		if (cmpDecimal(total, DECIMAL_ZERO) === 0) return [];
		return [
			{
				expense_id: raw.expense_id,
				expense_entry_id: raw.expense_entry_id,
				group_id: raw.group_id,
				dated_on: raw.dated_on,
				kind: 'duty',
				amount: formatDecimalFixed(total, scale)
			}
		];
	}
	const vat = parseDecimalUnsafe(raw.tax_amount);
	const dutyPart = subDecimal(total, vat);
	const out: ExpenseLine[] = [];
	if (cmpDecimal(vat, DECIMAL_ZERO) !== 0) {
		out.push({
			expense_id: raw.expense_id,
			expense_entry_id: `${raw.expense_entry_id}:vat`,
			group_id: raw.group_id,
			dated_on: raw.dated_on,
			kind: 'import_vat',
			amount: formatDecimalFixed(vat, scale)
		});
	}
	if (cmpDecimal(dutyPart, DECIMAL_ZERO) !== 0) {
		out.push({
			expense_id: raw.expense_id,
			expense_entry_id: `${raw.expense_entry_id}:duty`,
			group_id: raw.group_id,
			dated_on: raw.dated_on,
			kind: 'duty',
			amount: formatDecimalFixed(dutyPart, scale)
		});
	}
	return out;
}

/**
 * Partition hooked expense-invoice lines (`005` customs duty, `002` import VAT) into exactly one
 * bucket each: allocated PO-line shares, unattached (no positive receipt weight), or before-start
 * (positive weights fall outside the report window).
 */
export function summarizeExpenses(
	lines: readonly ExpenseLine[],
	weights: readonly HookWeight[],
	reportKeys: ReadonlySet<string>,
	scale = 2
) {
	const weightsByGroup = new Map<string, HookWeight[]>();
	for (const item of weights) {
		if (cmpDecimal(parseDecimalUnsafe(item.weight), DECIMAL_ZERO) <= 0) continue;
		const list = weightsByGroup.get(item.group_id);
		if (list) list.push(item);
		else weightsByGroup.set(item.group_id, [item]);
	}
	const pairs: ExpenseSharePair[] = [];
	let unattachedRows = 0;
	let unattachedAmount: ScaledDecimal = DECIMAL_ZERO;
	let beforeStartRows = 0;
	let beforeStartAmount: ScaledDecimal = DECIMAL_ZERO;
	for (const line of lines) {
		const groupWeights = weightsByGroup.get(line.group_id);
		const datedInWindow = line.dated_on >= historyFrom;
		if (!groupWeights || groupWeights.length === 0) {
			if (datedInWindow) {
				unattachedRows++;
				unattachedAmount = addDecimal(unattachedAmount, parseDecimalUnsafe(line.amount));
			}
			continue;
		}
		if (!groupWeights.some((item) => item.in_report)) {
			if (datedInWindow) {
				beforeStartRows++;
				beforeStartAmount = addDecimal(beforeStartAmount, parseDecimalUnsafe(line.amount));
			}
			continue;
		}
		for (const item of groupWeights)
			pairs.push({
				expense_id: line.expense_id,
				expense_entry_id: line.expense_entry_id,
				kind: line.kind,
				amount: line.amount,
				dated_on: line.dated_on,
				order_id: item.order_id,
				entry_id: item.entry_id,
				weight: item.weight
			});
	}
	const shares = allocateExpenses(pairs, scale);
	const off = sharesOffReport(pairs, shares, reportKeys);
	return {
		shares,
		notice: {
			unattached_rows: unattachedRows,
			unattached_amount: formatDecimalFixed(unattachedAmount, scale),
			before_start_rows: beforeStartRows + off.rows,
			before_start_amount: formatDecimalFixed(addDecimal(beforeStartAmount, off.amount), scale)
		}
	};
}

/**
 * Share each expense-invoice line (`005` customs duty or `002` import VAT) over the PO lines its
 * hook group reaches, weighted by positive net receipt amount. Each share rounds half-up to minor
 * units; the last PO line (by order id, then entry id) takes the remainder so shares add back to
 * the charge exactly.
 */
export function allocateExpenses(
	pairs: readonly ExpenseSharePair[],
	scale = 2
): Map<string, { duty: string | null; import_vat: string | null; tax_paid_on: string | null }> {
	const byExpense = new Map<string, ExpenseSharePair[]>();
	for (const pair of pairs) {
		const key = `${pair.expense_id}/${pair.expense_entry_id}`;
		const list = byExpense.get(key);
		if (list) list.push(pair);
		else byExpense.set(key, [pair]);
	}
	const compareId = (a: string, b: string) => {
		const ai = BigInt(a);
		const bi = BigInt(b);
		return ai < bi ? -1 : ai > bi ? 1 : 0;
	};
	const totals = new Map<
		string,
		{ duty: ScaledDecimal | null; import_vat: ScaledDecimal | null; tax_paid_on: string | null }
	>();
	for (const group of byExpense.values()) {
		const ordered = group
			.filter((pair) => cmpDecimal(parseDecimalUnsafe(pair.weight), DECIMAL_ZERO) > 0)
			.sort((a, b) => compareId(a.order_id, b.order_id) || compareId(a.entry_id, b.entry_id));
		if (ordered.length === 0) continue;
		const first = ordered[0];
		if (!first) continue;
		const charge = roundDecimal(parseDecimalUnsafe(first.amount), scale, 'half-from-zero');
		let totalWeight: ScaledDecimal = DECIMAL_ZERO;
		for (const pair of ordered)
			totalWeight = addDecimal(totalWeight, parseDecimalUnsafe(pair.weight));
		let given: ScaledDecimal = DECIMAL_ZERO;
		ordered.forEach((pair, index) => {
			const share =
				index === ordered.length - 1
					? subDecimal(charge, given)
					: (divDecimal(
							mulDecimal(charge, parseDecimalUnsafe(pair.weight)),
							totalWeight,
							scale,
							'half-from-zero'
						) ?? DECIMAL_ZERO);
			given = addDecimal(given, share);
			const key = `${pair.order_id}/${pair.entry_id}`;
			const current = totals.get(key) ?? { duty: null, import_vat: null, tax_paid_on: null };
			current[pair.kind] = addDecimal(current[pair.kind] ?? DECIMAL_ZERO, share);
			if (
				pair.dated_on !== undefined &&
				(current.tax_paid_on === null || pair.dated_on > current.tax_paid_on)
			) {
				current.tax_paid_on = pair.dated_on;
			}
			totals.set(key, current);
		});
	}
	return new Map(
		[...totals].map(([key, value]) => [
			key,
			{
				duty: value.duty === null ? null : formatDecimalFixed(value.duty, scale),
				import_vat: value.import_vat === null ? null : formatDecimalFixed(value.import_vat, scale),
				tax_paid_on: value.tax_paid_on
			}
		])
	);
}

/**
 * Count distinct expense lines and total allocated amount that landed on PO lines outside
 * `reportKeys`, so every cent falls into exactly one bucket: rows, unattached or before-start.
 */
export function sharesOffReport(
	pairs: readonly ExpenseSharePair[],
	shares: ReadonlyMap<string, { duty: string | null; import_vat: string | null }>,
	reportKeys: ReadonlySet<string>
): { readonly rows: number; readonly amount: ScaledDecimal } {
	const expenseLines = new Set<string>();
	const offKeys = new Set<string>();
	for (const pair of pairs) {
		const key = `${pair.order_id}/${pair.entry_id}`;
		if (reportKeys.has(key) || cmpDecimal(parseDecimalUnsafe(pair.weight), DECIMAL_ZERO) <= 0)
			continue;
		expenseLines.add(`${pair.expense_id}/${pair.expense_entry_id}`);
		offKeys.add(key);
	}
	let amount: ScaledDecimal = DECIMAL_ZERO;
	for (const key of offKeys) {
		const share = shares.get(key);
		if (share?.duty) amount = addDecimal(amount, parseDecimalUnsafe(share.duty));
		if (share?.import_vat) amount = addDecimal(amount, parseDecimalUnsafe(share.import_vat));
	}
	return { rows: expenseLines.size, amount };
}

function coversLess(part: string | null, whole: string | null): boolean {
	if (part === null || whole === null) return false;
	const p = parseDecimalUnsafe(part);
	const w = parseDecimalUnsafe(whole);
	if (cmpDecimal(w, DECIMAL_ZERO) === 0) return false;
	if (cmpDecimal(p, DECIMAL_ZERO) === 0) return true;
	if (cmpDecimal(p, DECIMAL_ZERO) < 0 !== cmpDecimal(w, DECIMAL_ZERO) < 0) return false;
	return cmpDecimal(absDecimal(p), absDecimal(w)) < 0;
}

const statusByCode: Readonly<Record<number, PurchasePaymentStatus>> = {
	0: 'unpaid',
	1: 'partial',
	2: 'paid'
};

/**
 * Payment status of one PO line: uninvoiced when no purchase invoice exists; otherwise derived from
 * its invoices' payable states, downgraded from `paid` to `partial` if less than the ordered
 * quantity has been invoiced.
 */
export function purchasePaymentStatus(
	invoiceLines: number,
	statusMin: number | null,
	statusMax: number | null,
	invoicedQty: string | null,
	orderedQty: string | null,
	invoicedAmount?: string | null
): PurchasePaymentStatus | null {
	if (invoiceLines === 0) return 'uninvoiced';
	if (
		invoicedQty !== null &&
		invoicedAmount !== undefined &&
		invoicedAmount !== null &&
		cmpDecimal(parseDecimalUnsafe(invoicedQty), DECIMAL_ZERO) <= 0 &&
		cmpDecimal(parseDecimalUnsafe(invoicedAmount), DECIMAL_ZERO) === 0
	)
		return 'uninvoiced';
	if (statusMin === null || statusMax === null) return null;
	const status = statusMin === statusMax ? (statusByCode[statusMin] ?? null) : 'partial';
	return status === 'paid' && coversLess(invoicedQty, orderedQty) ? 'partial' : status;
}

export type TradeLine = {
	readonly $id: string;
	readonly order: Id<'orders'> | null;
	readonly order_number: string;
	readonly ordered_on: PlainDate;
	readonly party_name: string;
	readonly related_party: boolean;
	readonly staff_name: string;
	readonly model: string;
	readonly product_category: string | null;
	readonly unit: string;
	readonly quantity: string;
	readonly currency: string;
	readonly net: string | null;
	readonly tax: string | null;
	readonly total: string | null;
	readonly moved_qty: string | null;
	readonly unmoved_qty: string | null;
	readonly moved_on: PlainDate | null;
	readonly invoice_numbers: string;
	readonly invoiced_on: PlainDate | null;
	readonly billed_currency: string;
	readonly invoiced: string | null;
	readonly paid: string | null;
	readonly unpaid: string | null;
	readonly terms: string | null;
	readonly due_on: PlainDate | null;
	readonly payment: PurchasePaymentStatus | null;
	readonly paid_on: PlainDate | null;
	readonly note: string | null;
	readonly duty: string | null;
	readonly import_vat: string | null;
};

const unitPriceOf = (net: string | null, quantity: string): string | null => {
	if (net === null) return null;
	const q = parseDecimalUnsafe(quantity);
	if (cmpDecimal(q, DECIMAL_ZERO) === 0) return null;
	const div = divDecimal(parseDecimalUnsafe(net), q, 8, 'half-from-zero');
	return div === undefined ? null : formatDecimalFixed(div, 8);
};

/** A line in the unit people read (tonnes for kilograms), with its price for one of them. */
export const shownLine = (line: TradeLine, locale: string) => {
	const inUnit = (quantity: string | null) => qtyToDisplay(quantity, line.unit);
	return {
		...line,
		quantity: inUnit(line.quantity) ?? line.quantity,
		moved_qty: inUnit(line.moved_qty),
		unmoved_qty: inUnit(line.unmoved_qty),
		unit: displayUnit(line.unit, locale) || line.unit,
		price: shownPrice(unitPriceOf(line.net, line.quantity), line.unit, line.currency)
	};
};
export type ShownTradeLine = ReturnType<typeof shownLine>;
