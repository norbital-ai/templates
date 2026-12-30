// Pure zero-runtime-dep un-invoiced Purchase Order planned payment forecasting service.
// Computes open un-invoiced PO line commitments bucketed by per-line `estimated_payment_date`,
// strictly separate from Kingdee-reconciled Posted AP Aging (zero double-counting of invoiced quantities).
import {
	DECIMAL_ZERO,
	PlainDate,
	addDecimal,
	cmpDecimal,
	divDecimal,
	formatDecimalFixed,
	maxDecimal,
	mulDecimal,
	parseDecimalUnsafe,
	subDecimal,
	type Id,
	type ScaledDecimal
} from '@norbital-ai/fuselage/pure';
import { currencyDigits } from '../quantities/+service.js';

export const plannedPayablesBuckets = [
	'overdue',
	'due_7d',
	'due_30d',
	'due_60d',
	'over_60d',
	'undated'
] as const;
export type PlannedPayablesBucket = (typeof plannedPayablesBuckets)[number];

const compareAscii = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const dec = (value: string | null | undefined): ScaledDecimal =>
	value ? parseDecimalUnsafe(value) : DECIMAL_ZERO;

/** Active purchasing order lines for the un-invoiced AP cashflow forecast. */
export const plannedPayablesLinesRead = {
	name: 'planned_payables' as const,
	where: {
		order: {
			is: {
				direction: { eq: 'purchasing' as const },
				active: { eq: true }
			}
		}
	},
	limit: 10_000
} as const;

/** Non-void purchasing invoices used to subtract already-invoiced quantities from active PO lines. */
export const plannedPayablesInvoicesRead = {
	name: 'default' as const,
	omit: ['order'] as const,
	where: {
		kind: { eq: 'invoice' as const },
		status: { in: ['draft', 'issued'] as const },
		order: {
			is: {
				direction: { eq: 'purchasing' as const },
				active: { eq: true }
			}
		}
	},
	limit: 10_000
} as const;

export type PlannedPayableLineInput = {
	readonly id: Id<'order_lines'>;
	readonly product_name: string;
	readonly unit: string;
	readonly currency: string;
	readonly quantity: string;
	readonly total: string;
	readonly line_closed?: boolean | null | undefined;
	readonly estimated_payment_date?: PlainDate | null | undefined;
	readonly group?: { readonly estimated_delivery_date: PlainDate } | null | undefined;
	readonly order: {
		readonly id: Id<'orders'>;
		readonly number: string;
		readonly direction: 'sales' | 'purchasing';
		readonly party_name: string | null;
		readonly owner_name: string | null;
		readonly ordered_on: PlainDate;
		readonly estimated_delivery_date?: PlainDate | null | undefined;
		readonly active: boolean;
		readonly kingdee?: { readonly reference?: string | null | undefined } | null | undefined;
		readonly payment_terms?: { readonly name: string } | null | undefined;
		readonly ledger?: { readonly name: string } | null | undefined;
		readonly party?: { readonly related_party: boolean } | null | undefined;
	} | null;
};

export type PlannedPayableInvoiceInput = {
	readonly kind: 'invoice' | 'delivery';
	readonly status: 'draft' | 'issued' | 'void';
	readonly items?:
		| readonly {
				readonly order_line_id: string;
				readonly quantity: string;
		  }[]
		| null
		| undefined;
};

export type PlannedPayableRow = {
	readonly id: Id<'order_lines'>;
	readonly order_id: Id<'orders'>;
	readonly order_number: string;
	readonly kingdee_ref: string | null;
	readonly party_name: string;
	readonly related_party: boolean;
	readonly ledger_name: string;
	readonly owner_name: string;
	readonly payment_terms: string | null;
	readonly product_name: string;
	readonly unit: string;
	readonly currency: string;
	readonly ordered_qty: string;
	readonly invoiced_qty: string;
	readonly unbilled_qty: string;
	readonly line_total: string;
	readonly unbilled_amount: string;
	readonly delivery_date: PlainDate | null;
	readonly estimated_payment_date: PlainDate | null;
	readonly days_until_due: number | null;
	readonly bucket: PlannedPayablesBucket;
};

export type PlannedPayablesCurrencyTotals = {
	readonly currency: string;
	readonly lineCount: number;
	readonly total: string;
	readonly overdue: string;
	readonly due_7d: string;
	readonly due_30d: string;
	readonly due_60d: string;
	readonly over_60d: string;
	readonly undated: string;
};

/** Classifies a planned PO payment date relative to `asOf`. */
export function plannedPayablesBucket(
	estimatedPaymentDate: PlainDate | null,
	asOf: PlainDate
): PlannedPayablesBucket {
	if (estimatedPaymentDate === null) return 'undated';
	const daysUntil = PlainDate.diffDays(estimatedPaymentDate, asOf);
	if (daysUntil < 0) return 'overdue';
	if (daysUntil <= 7) return 'due_7d';
	if (daysUntil <= 30) return 'due_30d';
	if (daysUntil <= 60) return 'due_60d';
	return 'over_60d';
}

/** Builds un-invoiced PO line forecast rows and exact per-currency bucket rollups. */
export function buildPlannedPayables(args: {
	readonly lines: readonly PlannedPayableLineInput[];
	readonly invoices: readonly PlannedPayableInvoiceInput[];
	readonly asOf: PlainDate;
}): {
	readonly rows: readonly PlannedPayableRow[];
	readonly totals: readonly PlannedPayablesCurrencyTotals[];
} {
	const invoicedQtyByLine = new Map<string, ScaledDecimal>();
	for (const inv of args.invoices) {
		if (inv.kind !== 'invoice' || inv.status === 'void' || !inv.items) continue;
		for (const item of inv.items) {
			const qty = dec(item.quantity);
			if (cmpDecimal(qty, DECIMAL_ZERO) <= 0) continue;
			invoicedQtyByLine.set(
				item.order_line_id,
				addDecimal(invoicedQtyByLine.get(item.order_line_id) ?? DECIMAL_ZERO, qty)
			);
		}
	}

	const rows: PlannedPayableRow[] = [];
	const sums = new Map<
		string,
		{
			count: number;
			total: ScaledDecimal;
			buckets: Record<PlannedPayablesBucket, ScaledDecimal>;
		}
	>();

	for (const line of args.lines) {
		const order = line.order;
		if (order === null || order.direction !== 'purchasing' || !order.active) continue;
		if (line.line_closed === true) continue;
		const ordered = dec(line.quantity);
		const lineTotal = dec(line.total);
		if (cmpDecimal(ordered, DECIMAL_ZERO) <= 0 || cmpDecimal(lineTotal, DECIMAL_ZERO) <= 0) {
			continue;
		}
		const invoiced = invoicedQtyByLine.get(line.id) ?? DECIMAL_ZERO;
		const unbilled = maxDecimal(DECIMAL_ZERO, subDecimal(ordered, invoiced));
		if (cmpDecimal(unbilled, DECIMAL_ZERO) <= 0) continue;

		const digits = currencyDigits(line.currency);
		const unbilledAmountDec =
			cmpDecimal(unbilled, ordered) >= 0
				? lineTotal
				: (divDecimal(mulDecimal(lineTotal, unbilled), ordered, digits) ?? DECIMAL_ZERO);
		const unbilledAmountStr = formatDecimalFixed(unbilledAmountDec, digits);
		const roundedAmount = parseDecimalUnsafe(unbilledAmountStr);
		if (cmpDecimal(roundedAmount, DECIMAL_ZERO) <= 0) continue;

		const payDate = line.estimated_payment_date ?? null;
		const bucket = plannedPayablesBucket(payDate, args.asOf);
		const daysUntil = payDate === null ? null : PlainDate.diffDays(payDate, args.asOf);

		rows.push({
			id: line.id,
			order_id: order.id,
			order_number: order.number,
			kingdee_ref: order.kingdee?.reference?.trim() || null,
			party_name: order.party_name ?? '',
			related_party: order.party?.related_party === true,
			ledger_name: order.ledger?.name ?? '',
			owner_name: order.owner_name ?? '',
			payment_terms: order.payment_terms?.name ?? null,
			product_name: line.product_name,
			unit: line.unit,
			currency: line.currency,
			ordered_qty: formatDecimalFixed(ordered, 3),
			invoiced_qty: formatDecimalFixed(invoiced, 3),
			unbilled_qty: formatDecimalFixed(unbilled, 3),
			line_total: formatDecimalFixed(lineTotal, digits),
			unbilled_amount: unbilledAmountStr,
			delivery_date: line.group?.estimated_delivery_date ?? order.estimated_delivery_date ?? null,
			estimated_payment_date: payDate,
			days_until_due: daysUntil,
			bucket
		});

		const acc = sums.get(line.currency) ?? {
			count: 0,
			total: DECIMAL_ZERO,
			buckets: {
				overdue: DECIMAL_ZERO,
				due_7d: DECIMAL_ZERO,
				due_30d: DECIMAL_ZERO,
				due_60d: DECIMAL_ZERO,
				over_60d: DECIMAL_ZERO,
				undated: DECIMAL_ZERO
			}
		};
		acc.count += 1;
		acc.total = addDecimal(acc.total, roundedAmount);
		acc.buckets[bucket] = addDecimal(acc.buckets[bucket], roundedAmount);
		sums.set(line.currency, acc);
	}

	rows.sort((a, b) => {
		const da = a.estimated_payment_date ?? '9999-12-31';
		const db = b.estimated_payment_date ?? '9999-12-31';
		return (
			compareAscii(da, db) ||
			compareAscii(a.order_number, b.order_number) ||
			compareAscii(a.id, b.id)
		);
	});

	const totals: PlannedPayablesCurrencyTotals[] = [...sums.entries()]
		.sort(([a], [b]) => compareAscii(a, b))
		.map(([currency, acc]) => {
			const digits = currencyDigits(currency);
			return {
				currency,
				lineCount: acc.count,
				total: formatDecimalFixed(acc.total, digits),
				overdue: formatDecimalFixed(acc.buckets.overdue, digits),
				due_7d: formatDecimalFixed(acc.buckets.due_7d, digits),
				due_30d: formatDecimalFixed(acc.buckets.due_30d, digits),
				due_60d: formatDecimalFixed(acc.buckets.due_60d, digits),
				over_60d: formatDecimalFixed(acc.buckets.over_60d, digits),
				undated: formatDecimalFixed(acc.buckets.undated, digits)
			};
		});

	return { rows, totals };
}
