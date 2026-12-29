// Direct-import formal verification of project cashflow read descriptors, ad-hoc cost mapping, and signed credit-note cashflow conservation.
import { addDecimal, PlainDate, subDecimal } from '@norbital-ai/fuselage/pure';
import { moneyStr, toDecimal, ZERO } from '../decimal/+service.ts';
import {
	adhocLedgerCosts,
	adhocTotalsRead,
	billsRead,
	contractLinesRead,
	documentLinesRead,
	negativeCreditsRead,
	projectCashflow
} from './+service.ts';

type CreditSign = 'positive_stored' | 'negative_stored' | 'mixed_stored';
type DateFallback = 'paid' | 'due' | 'today';

let creditSign: CreditSign = 'positive_stored';
let dateFallback: DateFallback = 'paid';

export function setCashflowCase(c: CreditSign, d: DateFallback) {
	creditSign = c;
	dateFallback = d;
}

const PROJECT_ID = 'proj_1';

/** Cashflow preserves Σ(inflow - outflow) = net, always subtracts |credit_note|, orders months deterministically, and produces valid query specs. */
export function projectCashflowSound() {
	const br = billsRead(PROJECT_ID);
	const ncr = negativeCreditsRead(PROJECT_ID);
	const clr = contractLinesRead(PROJECT_ID, null);
	const dlr = documentLinesRead(PROJECT_ID, null);
	const atr = adhocTotalsRead(PROJECT_ID);
	if (
		br.name !== 'default' ||
		ncr.where.doc_type.eq !== 'credit_note' ||
		clr.name !== 'ledger' ||
		dlr.name !== 'ledger' ||
		atr.name !== 'default'
	) {
		return false;
	}

	const mapped = adhocLedgerCosts(
		[
			{
				key: {
					status: 'incurred',
					unit: 'ls',
					'catalog_item_id.code': 'PRELIM',
					'catalog_item_id.name': 'Preliminaries'
				},
				count: 1,
				sum: { amount: '120.00' }
			}
		],
		'Catalog'
	);
	if (mapped.length !== 1 || mapped[0]?.title !== 'Catalog' || mapped[0]?.amount !== '120.00') {
		return false;
	}

	const creditPaid = dateFallback === 'paid' ? PlainDate.unsafe('2026-06-01') : null;
	const creditDue = dateFallback === 'due' ? PlainDate.unsafe('2026-07-01') : null;
	const creditTotal =
		creditSign === 'positive_stored'
			? '40.00'
			: creditSign === 'negative_stored'
				? '-40.00'
				: '10.00';
	const creditNegative =
		creditSign === 'positive_stored'
			? []
			: [
					{
						key: {
							doc_type: 'credit_note' as const,
							direction: 'outflow' as const,
							paid_date: creditPaid,
							due_date: creditDue,
							issue_date: null
						},
						count: 1,
						sum: { net_amount: creditSign === 'negative_stored' ? '-40.00' : '-15.00' }
					}
				];

	const cash = projectCashflow(
		[
			{
				key: {
					doc_type: 'progress_claim',
					direction: 'inflow',
					paid_date: PlainDate.unsafe('2026-05-01'),
					due_date: null,
					issue_date: null
				},
				count: 1,
				sum: { net_amount: '500.00' }
			},
			{
				key: {
					doc_type: 'invoice',
					direction: 'outflow',
					paid_date: PlainDate.unsafe('2026-06-01'),
					due_date: null,
					issue_date: null
				},
				count: 1,
				sum: { net_amount: '200.00' }
			},
			{
				key: {
					doc_type: 'credit_note',
					direction: 'outflow',
					paid_date: creditPaid,
					due_date: creditDue,
					issue_date: null
				},
				count: 1,
				sum: { net_amount: creditTotal }
			}
		],
		creditNegative,
		'2026-08-15'
	);

	// All 3 credit cases represent |x| = 40.00 (positive: 40; negative: -40; mixed: +25 and -15 -> sum=+10, neg=-15 => 2*(-15)-10 = -40)
	// Net = 500 - (200 - 40) = 340.00
	if (cash.net !== '340.00') return false;

	// Conservation across monthly buckets and ascending month order
	let acc = ZERO;
	for (let i = 0; i < cash.months.length; i++) {
		const m = cash.months[i];
		if (m === undefined) return false;
		if (i > 0) {
			const prev = cash.months[i - 1];
			if (prev === undefined || !(prev.month < m.month)) return false;
		}
		acc = addDecimal(acc, subDecimal(toDecimal(m.inflow), toDecimal(m.outflow)));
	}
	return moneyStr(acc) === cash.net;
}
