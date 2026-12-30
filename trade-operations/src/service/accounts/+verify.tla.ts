// Direct-import formal verification of `./+service.ts` (aging buckets, unaudited toggle, unbilled order projection with zero double-counting, credit/receipt settlement conservation, lateness, totals).
import { PlainDate, type Id } from '@norbital-ai/fuselage/pure';
import type { InstanceId, QueryRow } from '@norbital-ai/fuselage';
import {
	accountKey,
	accountTotals,
	accountsRead,
	accrualsOn,
	agedAccounts,
	agedEntries,
	agingBucket,
	buildUnbilledOrderEntries,
	currentOverdueRead,
	currentOverdueTotals,
	dueDateForTerm,
	lateness,
	mergeAgingEntries,
	openInvoices,
	parseSettlementRules,
	unbilledInvoicesRead,
	unbilledOrdersRead
} from './+service.ts';

type DueCase = 'none' | 'future' | 'late_15' | 'late_45' | 'late_100';
type UnappliedCash = '0' | '40' | '100';

const ON = PlainDate.make('2026-06-15');

let dueCase: DueCase = 'late_45';
let cashAmt: UnappliedCash = '40';
let includeUnaudited = false;
let includeOrders = false;

export function setAgingCase(d: DueCase, c: UnappliedCash, unaudited: boolean, orders: boolean) {
	dueCase = d;
	cashAmt = c;
	includeUnaudited = unaudited;
	includeOrders = orders;
}

const isTestId = <T extends string>(raw: string): raw is Id<T> => raw.length > 0;
const testId = <T extends string>(raw: string): Id<T> => {
	if (!isTestId<T>(raw)) throw new RangeError('Empty test id');
	return raw;
};

const isTestInstanceId = <D extends string>(raw: string): raw is InstanceId<D> => raw.length > 0;
const testInstanceId = <D extends string>(raw: string): InstanceId<D> => {
	if (!isTestInstanceId<D>(raw)) throw new RangeError('Empty test instance id');
	return raw;
};

const dueOf = (d: DueCase): PlainDate | null =>
	d === 'none'
		? null
		: d === 'future'
			? PlainDate.make('2026-06-20')
			: d === 'late_15'
				? PlainDate.make('2026-05-31')
				: d === 'late_45'
					? PlainDate.make('2026-05-01')
					: PlainDate.make('2026-03-01');

/** Credit/receipt settlement, unaudited toggle, and unbilled order merge preserve exact net balances with zero double-counting. */
export function agingSettlementAndTotalsSound() {
	const due = dueOf(dueCase);
	const bucket = agingBucket(due, ON);
	if (dueCase === 'none' && bucket !== 'undated') return false;
	if (dueCase === 'future' && bucket !== 'not_due') return false;
	if (dueCase === 'late_15' && bucket !== '1_30') return false;
	if (dueCase === 'late_45' && bucket !== '31_60') return false;
	if (dueCase === 'late_100' && bucket !== 'over_90') return false;

	const partyId = testId<'parties'>('party1');
	const srcId = testInstanceId<'kingdee'>('src1');
	const q = accountsRead('sales', ON, partyId);
	if (q.where.dated_on.lte !== ON) return false;
	if (unbilledOrdersRead('sales').name !== 'unbilled_orders') return false;
	if (unbilledInvoicesRead('sales').name !== 'invoice_list') return false;

	const entries: QueryRow<'account_entries', 'aging'>[] = [
		{
			id: testId<'account_entries'>('e1'),
			revision: 1,
			direction: 'sales',
			external_code: '1',
			kind: 'invoice',
			reference: 'INV-1',
			currency: 'SGD',
			party: { id: partyId, revision: 1, name: 'Buyer A', related_party: false },
			source: { id: srcId, revision: 1, name: 'SG' },
			order: null,
			staff_name: 'Alice',
			dated_on: PlainDate.make('2026-02-01'),
			due_on: due,
			settled_on: null,
			settlement: null,
			delivered_on: null,
			reverses: null,
			standalone: false,
			audited: true,
			offsets: null,
			remaining: '100.00',
			settlements: []
		},
		{
			// Unaudited Kingdee invoice: excluded by default, included when includeUnaudited === true
			id: testId<'account_entries'>('e_un'),
			revision: 1,
			direction: 'sales',
			external_code: '9',
			kind: 'invoice',
			reference: 'INV-UNAUDITED',
			currency: 'SGD',
			party: { id: partyId, revision: 1, name: 'Buyer A', related_party: false },
			source: { id: srcId, revision: 1, name: 'SG' },
			order: null,
			staff_name: 'Alice',
			dated_on: PlainDate.make('2026-06-10'),
			due_on: PlainDate.make('2026-06-25'),
			settled_on: null,
			settlement: null,
			delivered_on: null,
			reverses: null,
			standalone: false,
			audited: false,
			offsets: null,
			remaining: '50.00',
			settlements: []
		},
		...(cashAmt === '0'
			? []
			: [
					{
						id: testId<'account_entries'>('e2'),
						revision: 1,
						direction: 'sales' as const,
						external_code: '2',
						kind: 'receipt' as const,
						reference: 'RCP-1',
						currency: 'SGD' as const,
						party: { id: partyId, revision: 1, name: 'Buyer A', related_party: false },
						source: { id: srcId, revision: 1, name: 'SG' },
						order: null,
						staff_name: 'Alice',
						dated_on: PlainDate.make('2026-06-01'),
						due_on: null,
						settled_on: null,
						settlement: null,
						delivered_on: null,
						reverses: null,
						standalone: false,
						audited: true,
						offsets: null,
						remaining: `${cashAmt}.00`,
						settlements: []
					}
				]),
		{
			id: testId<'account_entries'>('e3'),
			revision: 1,
			direction: 'sales',
			external_code: '3',
			kind: 'accrual',
			reference: '2026-05',
			currency: 'SGD',
			party: null,
			source: { id: srcId, revision: 1, name: 'SG' },
			order: null,
			staff_name: null,
			dated_on: PlainDate.make('2026-05-31'),
			due_on: null,
			settled_on: null,
			settlement: null,
			delivered_on: null,
			reverses: null,
			standalone: false,
			audited: true,
			offsets: null,
			remaining: '25.00',
			settlements: []
		}
	];

	const acc = accrualsOn(entries);
	if (acc.length !== 1 || acc[0]?.amount !== '25.00') return false;

	// Default posted-only check (includeUnaudited = false)
	const postedAged = agedEntries(entries, ON);
	if (postedAged.some((e) => !e.audited)) return false;
	const postedAccounts = agedAccounts(postedAged);
	const fastRead = currentOverdueRead('sales', ON);
	if (fastRead.name !== 'current_open' || fastRead.where.dated_on.lte !== ON) return false;
	const fastRows: QueryRow<'account_entries', 'current_open'>[] = entries
		.filter((e) => e.kind !== 'accrual')
		.map((e) => ({
			id: e.id,
			revision: 1,
			external_code: e.external_code,
			direction: e.direction,
			kind: e.kind,
			party: e.party?.id ?? null,
			order: null,
			dated_on: e.dated_on,
			due_on: e.due_on,
			currency: e.currency,
			remaining: e.remaining,
			reverses: e.reverses,
			standalone: e.standalone,
			audited: e.audited
		}));
	const fastOverdue = currentOverdueTotals(fastRows, ON);
	const fullOverdue = accountTotals(
		postedAccounts.filter((a) => a.overdue !== null),
		['overdue']
	);
	if (
		fastOverdue.length !== fullOverdue.length ||
		(fastOverdue.length > 0 &&
			fastOverdue[0]?.figures[0]?.value !== fullOverdue[0]?.figures[0]?.value)
	) {
		return false;
	}

	// Verify settlement rules & dueDateForTerm
	const rules = parseSettlementRules(
		'{"NET10":{"creditDays":10,"fromMonthEnd":false},"EOM30":{"creditDays":30,"fromMonthEnd":true}}'
	);
	if (
		dueDateForTerm(PlainDate.make('2026-06-10'), rules['NET10']) !== PlainDate.make('2026-06-20')
	) {
		return false;
	}
	if (
		dueDateForTerm(PlainDate.make('2026-06-10'), rules['EOM30']) !== PlainDate.make('2026-07-30')
	) {
		return false;
	}
	if (dueDateForTerm(null, rules['NET10']) !== null) return false;

	// Verify opt-in unaudited + unbilled order projection with zero double-counting:
	// Order line: ordered 10, total 200.00, 2 issued invoiced + 3 unaudited draft invoiced.
	// - When includeUnaudited=false: unbilled = (10-2)/10 * 200 = 160.00
	// - When includeUnaudited=true: unbilled = (10-5)/10 * 200 = 100.00 (no double-count with draft invoice!)
	const soId = testId<'orders'>('so-unlinked');
	const lineId = testId<'order_lines'>('line-unlinked');
	const orderEntries = includeOrders
		? buildUnbilledOrderEntries({
				direction: 'sales',
				lines: [
					{
						id: lineId,
						quantity: '10.000',
						total: '200.00',
						currency: 'SGD',
						line_closed: false,
						group: { estimated_delivery_date: PlainDate.make('2026-06-10') },
						order: {
							id: soId,
							number: 'SO-DRAFT-1',
							direction: 'sales',
							ordered_on: PlainDate.make('2026-06-01'),
							estimated_delivery_date: PlainDate.make('2026-06-10'),
							linked: false,
							unaudited: true,
							active: true,
							archived: false,
							voided: false,
							party: { id: partyId, name: 'Buyer A', related_party: false },
							ledger: { id: srcId, name: 'SG' },
							payment_terms: { name: 'Net 10', external_code: 'NET10' }
						}
					}
				],
				invoices: [
					{ status: 'issued', items: [{ order_line_id: lineId, quantity: '2.000' }] },
					{ status: 'draft', items: [{ order_line_id: lineId, quantity: '3.000' }] }
				],
				settlementRulesByLedger: new Map([[srcId, rules]]),
				on: ON,
				includeUnauditedInvoices: includeUnaudited
			})
		: [];
	if (includeOrders) {
		const expectedOrderAmt = includeUnaudited ? '100.00' : '160.00';
		if (
			orderEntries.length !== 1 ||
			orderEntries[0]?.balance !== expectedOrderAmt ||
			orderEntries[0]?.due_on !== PlainDate.make('2026-06-20') ||
			orderEntries[0]?.bucket !== 'not_due'
		) {
			return false;
		}
	}

	const activeAged = agedEntries(entries, ON, false, { includeUnaudited });
	const merged = mergeAgingEntries(activeAged, orderEntries);
	const key = accountKey({ party: partyId, currency: 'SGD' });
	const open = openInvoices(merged, new Set([key]));
	const accounts = agedAccounts(merged);
	const totals = accountTotals(accounts, ['owed']);

	const expectedNet =
		100 -
		Number(cashAmt) +
		(includeUnaudited ? 50 : 0) +
		(includeOrders ? (includeUnaudited ? 100 : 160) : 0);
	const lateConcern = lateness(dueCase === 'late_100' ? 106 : dueCase === 'late_45' ? 45 : 15);
	if (dueCase === 'late_100' && lateConcern[0]?.kind !== 'overdue') return false;

	if (expectedNet === 0) {
		return open.length === 0 && accounts.length === 0 && totals.length === 0;
	}
	const expectedOwed = `${expectedNet}.00`;
	return (
		accounts.length === 1 &&
		accounts[0]?.owed === expectedOwed &&
		totals[0]?.figures[0]?.value === expectedOwed
	);
}
