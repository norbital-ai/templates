import type { Id, ReadAnswer } from '@norbital-ai/fuselage';
import { BigDecimal } from 'effect';
import { STANDING } from '../../../lib/commercial/analytics.js';
import { moneyStr, toDecimal, ZERO } from '../../../lib/commercial/decimal.js';

/** The documents that bill cash: purchase and delivery orders commit or deliver, they never move it. */
const billed = (project: Id<'projects'>) =>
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
export const billsRead = (project: Id<'projects'>) =>
	({ commercial_documents: { where: billed(project), aggregate: totals } }) as const;

/** The credit notes stored as negative amounts, summed alike: a credit note always reduces cash (−|amount|). */
export const negativeCreditsRead = (project: Id<'projects'>) =>
	({
		commercial_documents: {
			where: { ...billed(project), doc_type: { eq: 'credit_note' }, net_amount: { lt: 0 } },
			aggregate: totals
		}
	}) as const;

type Bills = ReadAnswer<ReturnType<typeof billsRead>>['commercial_documents']['rows'];
type NegativeCredits = ReadAnswer<
	ReturnType<typeof negativeCreditsRead>
>['commercial_documents']['rows'];

const keyOf = ({ key }: Bills[number] | NegativeCredits[number]) =>
	[key.doc_type, key.direction, key.paid_date, key.due_date, key.issue_date].join('|');

/** The bills in and out by the month they were paid, else fall due, else were issued; and their net, in less out. */
export function projectCashflow(bills: Bills, negativeCredits: NegativeCredits, today: string) {
	const negative = new Map(
		negativeCredits.map((row) => [keyOf(row), toDecimal(row.sum?.net_amount)] as const)
	);
	const months = new Map<string, Record<'inflow' | 'outflow', BigDecimal.BigDecimal>>();
	let net = ZERO;
	for (const row of bills) {
		const { doc_type, direction, paid_date, due_date, issue_date } = row.key;
		const total = toDecimal(row.sum?.net_amount);
		const below = negative.get(keyOf(row)) ?? ZERO;
		// Σ −|x| = 2·Σ(x < 0) − Σx
		const signed =
			doc_type === 'credit_note' ? BigDecimal.subtract(BigDecimal.sum(below, below), total) : total;
		const month = (paid_date ?? due_date ?? issue_date ?? today).slice(0, 7);
		const sums = months.get(month) ?? { inflow: ZERO, outflow: ZERO };
		sums[direction] = BigDecimal.sum(sums[direction], signed);
		months.set(month, sums);
		net = direction === 'inflow' ? BigDecimal.sum(net, signed) : BigDecimal.subtract(net, signed);
	}
	return {
		net: moneyStr(net),
		months: [...months]
			.sort(([a], [b]) => a.localeCompare(b))
			.map(([month, { inflow, outflow }]) => ({
				month,
				inflow: moneyStr(inflow),
				outflow: moneyStr(outflow)
			}))
	};
}
