/**
 * Pure zero-dep project cashflow read descriptors and monthly inflow/outflow aggregation.
 */
import type { Cursor, Id, QueryAnswer } from '@norbital-ai/fuselage';
import { addDecimal, subDecimal, type ScaledDecimal } from '@norbital-ai/fuselage/pure';
import { STANDING } from '../commercial_analytics/+service.ts';
import { moneyStr, toDecimal, ZERO } from '../decimal/+service.ts';

const compareAscii = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** The documents that bill cash: purchase and delivery orders commit or deliver, they never move it. */
const billed = <P extends string>(project: P) =>
	({
		project_id: { eq: project },
		status: { in: STANDING },
		doc_type: { in: ['invoice', 'progress_claim', 'credit_note'] }
	}) as const;
const totals = {
	by: [
		'doc_type',
		'direction',
		{ month: 'paid_date' },
		{ month: 'due_date' },
		{ month: 'issue_date' }
	],
	sum: ['net_amount']
} as const;

/** A project's bills, summed over its whole history by type, direction and month, never a page of rows. */
export const billsRead = <P extends string = Id<'projects'>>(project: P) =>
	({ name: 'default', where: billed(project), aggregate: totals }) as const;

/** The credit notes stored as negative amounts, summed alike: a credit note always reduces cash (−|amount|). */
export const negativeCreditsRead = <P extends string = Id<'projects'>>(project: P) =>
	({
		name: 'default',
		where: { ...billed(project), doc_type: { eq: 'credit_note' }, net_amount: { lt: 0 } },
		aggregate: totals
	}) as const;

/** The contracts that commit cash. */
export const IN_FORCE = ['active', 'completed'] as const;

const LEDGER_PAGE = 200;

/** One page of the priced lines of a project's contracts in force: the ledger sums `everyPage` of them. */
export const contractLinesRead = <P extends string = Id<'projects'>>(
	project: P,
	after: Cursor | null
) =>
	({
		name: 'ledger',
		where: { project_id: { eq: project }, status: { in: IN_FORCE } },
		limit: LEDGER_PAGE,
		after
	}) as const;

/** One page of the priced lines of a project's standing documents: the ledger sums `everyPage` of them. */
export const documentLinesRead = <P extends string = Id<'projects'>>(
	project: P,
	after: Cursor | null
) =>
	({
		name: 'ledger',
		where: { project_id: { eq: project }, status: { in: STANDING } },
		limit: LEDGER_PAGE,
		after
	}) as const;

/** A project's approved and incurred ad-hoc costs, summed by catalogue item. */
export const adhocTotalsRead = <P extends string = Id<'projects'>>(project: P) =>
	({
		name: 'default',
		where: { project_id: { eq: project }, status: { in: ['approved', 'incurred'] } },
		aggregate: {
			by: ['status', 'unit', 'catalog_item_id.code', 'catalog_item_id.name'],
			sum: ['amount']
		}
	}) as const;

type AdhocTotalsSpec = {
	readonly name: 'default';
	readonly where: {
		readonly project_id: { readonly eq: Id<'projects'> };
		readonly status: { readonly in: readonly ['approved', 'incurred'] };
	};
	readonly aggregate: {
		readonly by: readonly ['status', 'unit', 'catalog_item_id.code', 'catalog_item_id.name'];
		readonly sum: readonly ['amount'];
	};
};

/** Those sums as the ledger takes them; `unnamed` names the ones whose catalogue item the reader may not see. */
export const adhocLedgerCosts = (
	totalsRows: QueryAnswer<'adhoc_costs', AdhocTotalsSpec>['rows'],
	unnamed: string
) =>
	totalsRows.map(({ key, sum }) => ({
		status: key.status,
		catalog_code: key['catalog_item_id.code'],
		catalog_name: key['catalog_item_id.name'],
		title: unnamed,
		unit: key.unit,
		amount: sum?.amount
	}));

type BillsSpec = {
	readonly name: 'default';
	readonly where: {
		readonly project_id: { readonly eq: Id<'projects'> };
		readonly status: { readonly in: typeof STANDING };
		readonly doc_type: { readonly in: readonly ['invoice', 'progress_claim', 'credit_note'] };
	};
	readonly aggregate: typeof totals;
};

type NegativeCreditsSpec = {
	readonly name: 'default';
	readonly where: {
		readonly project_id: { readonly eq: Id<'projects'> };
		readonly status: { readonly in: typeof STANDING };
		readonly doc_type: { readonly eq: 'credit_note' };
		readonly net_amount: { readonly lt: 0 };
	};
	readonly aggregate: typeof totals;
};

type Bills = QueryAnswer<'commercial_documents', BillsSpec>['rows'];
type NegativeCredits = QueryAnswer<'commercial_documents', NegativeCreditsSpec>['rows'];

const keyOf = ({ key }: Bills[number] | NegativeCredits[number]) =>
	[key.doc_type, key.direction, key.paid_date, key.due_date, key.issue_date].join('|');

/** The bills in and out by the month they were paid, else fall due, else were issued; and their net, in less out. */
export function projectCashflow(bills: Bills, negativeCredits: NegativeCredits, today: string) {
	const negative = new Map(
		negativeCredits.map((row) => [keyOf(row), toDecimal(row.sum?.net_amount)] as const)
	);
	const months = new Map<string, Record<'inflow' | 'outflow', ScaledDecimal>>();
	let net = ZERO;
	for (const row of bills) {
		const { doc_type, direction, paid_date, due_date, issue_date } = row.key;
		const total = toDecimal(row.sum?.net_amount);
		const below = negative.get(keyOf(row)) ?? ZERO;
		// Σ −|x| = 2·Σ(x < 0) − Σx
		const signed = doc_type === 'credit_note' ? subDecimal(addDecimal(below, below), total) : total;
		const month = (paid_date ?? due_date ?? issue_date ?? today).slice(0, 7);
		const sums = months.get(month) ?? { inflow: ZERO, outflow: ZERO };
		sums[direction] = addDecimal(sums[direction], signed);
		months.set(month, sums);
		net = direction === 'inflow' ? addDecimal(net, signed) : subDecimal(net, signed);
	}
	return {
		net: moneyStr(net),
		months: [...months]
			.sort(([a], [b]) => compareAscii(a, b))
			.map(([month, { inflow, outflow }]) => ({
				month,
				inflow: moneyStr(inflow),
				outflow: moneyStr(outflow)
			}))
	};
}
