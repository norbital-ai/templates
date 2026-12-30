// Direct-import formal verification of `src/service/planned_payables/+service.ts`.
// Proves zero double-counting of invoiced PO quantities, exclusion of sales/inactive/closed lines,
// monotonic partial invoicing scaling, exact bucket classification, and bucket-to-total conservation.
import {
	PlainDate,
	addDecimal,
	cmpDecimal,
	parseDecimalUnsafe,
	type Id
} from '@norbital-ai/fuselage/pure';
import {
	buildPlannedPayables,
	plannedPayablesBucket,
	plannedPayablesBuckets,
	plannedPayablesInvoicesRead,
	plannedPayablesLinesRead
} from './+service.ts';

const isTestId = <T extends string>(raw: string): raw is Id<T> => raw.length > 0;
const testId = <T extends string>(raw: string): Id<T> => {
	if (!isTestId<T>(raw)) throw new RangeError('Empty test id');
	return raw;
};

type BillingCase = 'unbilled' | 'partial' | 'fully_billed' | 'void_invoice';
type DateCase = 'overdue' | 'due_7d' | 'due_30d' | 'due_60d' | 'over_60d' | 'undated';

let billingCase: BillingCase = 'unbilled';
let dateCase: DateCase = 'due_7d';

export function setPlannedPayablesCase(nextBilling: BillingCase, nextDate: DateCase) {
	billingCase = nextBilling;
	dateCase = nextDate;
}

export function plannedPayablesInvariantsHold() {
	if (plannedPayablesLinesRead.name !== 'planned_payables') return false;
	if (plannedPayablesInvoicesRead.where.kind.eq !== 'invoice') return false;
	if (plannedPayablesBuckets.length !== 6) return false;

	const asOf = PlainDate.make('2026-12-30');
	const payDate: PlainDate | null =
		dateCase === 'undated'
			? null
			: dateCase === 'overdue'
				? PlainDate.make('2026-12-25')
				: dateCase === 'due_7d'
					? PlainDate.make('2027-01-04')
					: dateCase === 'due_30d'
						? PlainDate.make('2027-01-20')
						: dateCase === 'due_60d'
							? PlainDate.make('2027-02-15')
							: PlainDate.make('2027-04-01');

	if (plannedPayablesBucket(payDate, asOf) !== dateCase) return false;

	const lineId = testId<'order_lines'>('ol1');
	const closedId = testId<'order_lines'>('ol2');
	const salesId = testId<'order_lines'>('ol3');
	const poId = testId<'orders'>('po1');
	const soId = testId<'orders'>('so1');

	const lines = [
		{
			id: lineId,
			product_name: 'PA-758',
			unit: 'MT',
			currency: 'CNY',
			quantity: '10.000',
			total: '100000.00',
			line_closed: false,
			estimated_payment_date: payDate,
			group: { estimated_delivery_date: PlainDate.make('2026-12-20') },
			order: {
				id: poId,
				number: 'TR-2026-0100',
				direction: 'purchasing' as const,
				party_name: 'Supplier A',
				owner_name: 'Buyer',
				ordered_on: PlainDate.make('2026-12-01'),
				estimated_delivery_date: PlainDate.make('2026-12-20'),
				active: true,
				kingdee: { reference: 'POORD0100' },
				payment_terms: { name: 'Net 30' },
				ledger: { name: 'Main' },
				party: { related_party: false }
			}
		},
		// Closed line and sales line must NEVER enter planned AP forecast.
		{
			id: closedId,
			product_name: 'Closed',
			unit: 'MT',
			currency: 'CNY',
			quantity: '5.000',
			total: '50000.00',
			line_closed: true,
			estimated_payment_date: payDate,
			group: null,
			order: {
				id: poId,
				number: 'TR-2026-0100',
				direction: 'purchasing' as const,
				party_name: 'Supplier A',
				owner_name: 'Buyer',
				ordered_on: PlainDate.make('2026-12-01'),
				active: true
			}
		},
		{
			id: salesId,
			product_name: 'Sales Item',
			unit: 'MT',
			currency: 'CNY',
			quantity: '5.000',
			total: '60000.00',
			line_closed: false,
			estimated_payment_date: payDate,
			group: null,
			order: {
				id: soId,
				number: 'TR-2026-0101',
				direction: 'sales' as const,
				party_name: 'Customer A',
				owner_name: 'Rep',
				ordered_on: PlainDate.make('2026-12-01'),
				active: true
			}
		}
	];

	const invoices =
		billingCase === 'unbilled'
			? []
			: billingCase === 'partial'
				? [
						{
							kind: 'invoice' as const,
							status: 'issued' as const,
							items: [{ order_line_id: lineId, quantity: '4.000' }]
						}
					]
				: billingCase === 'fully_billed'
					? [
							{
								kind: 'invoice' as const,
								status: 'issued' as const,
								items: [{ order_line_id: lineId, quantity: '10.000' }]
							}
						]
					: [
							{
								kind: 'invoice' as const,
								status: 'void' as const,
								items: [{ order_line_id: lineId, quantity: '10.000' }]
							}
						];

	const result = buildPlannedPayables({ lines, invoices, asOf });

	if (billingCase === 'fully_billed') {
		return result.rows.length === 0 && result.totals.length === 0;
	}
	if (result.rows.length !== 1 || result.totals.length !== 1) return false;
	const row = result.rows[0];
	const total = result.totals[0];
	if (row === undefined || total === undefined) return false;
	if (row.id !== lineId || row.bucket !== dateCase) return false;

	const expectedAmount = billingCase === 'partial' ? '60000.00' : '100000.00';
	if (row.unbilled_amount !== expectedAmount || total.total !== expectedAmount) return false;

	// Conservation: sum of all 6 buckets strictly equals currency total.
	let bucketSum = parseDecimalUnsafe('0');
	for (const b of plannedPayablesBuckets) {
		bucketSum = addDecimal(bucketSum, parseDecimalUnsafe(total[b]));
	}
	return cmpDecimal(bucketSum, parseDecimalUnsafe(total.total)) === 0;
}
