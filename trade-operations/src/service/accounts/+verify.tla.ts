// Direct-import formal verification of `./+service.ts` (aging buckets, credit/receipt settlement conservation, lateness, totals).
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
	currentOverdueRead,
	currentOverdueTotals,
	lateness,
	openInvoices
} from './+service.ts';

type DueCase = 'none' | 'future' | 'late_15' | 'late_45' | 'late_100';
type UnappliedCash = '0' | '40' | '100';

const ON = PlainDate.make('2026-06-15');

let dueCase: DueCase = 'late_45';
let cashAmt: UnappliedCash = '40';

export function setAgingCase(d: DueCase, c: UnappliedCash) {
	dueCase = d;
	cashAmt = c;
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

/** Credit/receipt settlement preserves net balance `owed = invoice - cash`, bucket classification, and lateness concerns. */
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
			offsets: null,
			remaining: '100.00',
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
			offsets: null,
			remaining: '25.00',
			settlements: []
		}
	];

	const acc = accrualsOn(entries);
	if (acc.length !== 1 || acc[0]?.amount !== '25.00') return false;

	const aged = agedEntries(entries, ON);
	const key = accountKey({ party: partyId, currency: 'SGD' });
	const open = openInvoices(aged, new Set([key]));
	const accounts = agedAccounts(aged);
	const totals = accountTotals(accounts, ['owed']);

	if (cashAmt === '100') {
		return open.length === 0 && accounts.length === 0 && totals.length === 0;
	}
	const expectedOwed = cashAmt === '40' ? '60.00' : '100.00';
	const lateConcern = lateness(dueCase === 'late_100' ? 106 : dueCase === 'late_45' ? 45 : 15);
	if (dueCase === 'late_100' && lateConcern[0]?.kind !== 'overdue') return false;
	const fastRead = currentOverdueRead('sales', ON);
	if (fastRead.name !== 'current_open' || fastRead.where.dated_on.lte !== ON) return false;
	const fastRows: QueryRow<'account_entries', 'current_open'>[] = entries
		.filter((e) => e.kind !== 'accrual')
		.map((e) => ({
			id: e.id,
			revision: e.revision,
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
			standalone: e.standalone
		}));
	const fastOverdue = currentOverdueTotals(fastRows, ON);
	const fullOverdue = accountTotals(
		accounts.filter((a) => a.overdue !== null),
		['overdue']
	);
	const overdueParity =
		fastOverdue.length === fullOverdue.length &&
		(fastOverdue.length === 0 ||
			fastOverdue[0]?.figures[0]?.value === fullOverdue[0]?.figures[0]?.value);
	return (
		overdueParity &&
		open.length === 1 &&
		accounts.length === 1 &&
		accounts[0]?.owed === expectedOwed &&
		totals[0]?.figures[0]?.value === expectedOwed
	);
}
