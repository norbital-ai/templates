// What a commission run pays: its own month's receipts, and what each closed month has come to since it was paid.
import { Decimal, type Id, type PlainDate, type Row } from '@norbital-ai/fuselage';
import { BigDecimal } from 'effect';
import { invoiceOf, type CommissionLine } from './monthly-commission.js';
import { currencyDigits } from './purchase-listing.js';

const decimal = BigDecimal.fromStringUnsafe;
const ZERO = BigDecimal.fromBigInt(0n);

type RunLine = Omit<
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
const FIGURES: ReadonlySet<string> = new Set([
	'quantity',
	'floor_net',
	'spread',
	'received',
	'paid_before',
	'amount'
]);
const told = (line: RunLine) =>
	JSON.stringify(
		runLineFields.map((name) => {
			const value = line[name];
			return typeof value === 'string' && FIGURES.has(name)
				? BigDecimal.format(BigDecimal.normalize(decimal(value)))
				: value;
		})
	);
/** Two sets of lines that say the same, whatever their order and however their figures are written. */
export const sameLines = (kept: readonly RunLine[], wanted: readonly RunLine[]) =>
	kept.length === wanted.length &&
	JSON.stringify(kept.map(told).toSorted()) === JSON.stringify(wanted.map(told).toSorted());
/** A line of a run, and whose statement it is on. */
export type OwnedLine = { readonly owner: Id<'sys_user'>; readonly line: RunLine };
type Override = Pick<
	Row<'commission_overrides'>,
	'id' | 'owner' | 'currency' | 'amount' | 'order' | 'reason'
>;
/** What closed runs paid one salesperson for one thing in a month. */
export type Paid = Pick<RunLine, 'subject' | 'currency' | 'order' | 'reference' | 'product'> & {
	readonly owner: Id<'sys_user'>;
	readonly amount: string;
};

const lineOf = ({ owner, ...receipt }: CommissionLine): OwnedLine => ({
	owner,
	line: { ...receipt, paid_before: null }
});
const exceptionLine = (period: PlainDate, exception: Override): OwnedLine => ({
	owner: exception.owner,
	line: {
		...NO_DETAIL,
		status: 'adjustment',
		period,
		subject: `override:${exception.id}`,
		order: exception.order,
		reference: exception.reason,
		currency: exception.currency,
		amount: exception.amount
	}
});
const NO_DETAIL = {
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

/** The month a monthly run pays, line by line: what earned, what came too late, and what cannot be worked out yet. */
export const monthLines = (
	period: PlainDate,
	receipts: readonly CommissionLine[],
	exceptions: readonly Override[]
): readonly OwnedLine[] => [
	...receipts.map(lineOf),
	...exceptions.map((exception) => exceptionLine(period, exception))
];

/**
 * What a closed month still owes, or was paid too much: what it comes to today less what closed runs paid for it, an
 * invoice line at a time. However often something was corrected, one line carries the difference. An invoice line that
 * cannot be worked out moves no money until it can, and is named again.
 */
export function correctionLines(
	period: PlainDate,
	receipts: readonly CommissionLine[],
	exceptions: readonly Override[],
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
			due: BigDecimal.BigDecimal;
			paid: BigDecimal.BigDecimal;
		}
	>();
	const at = (owner: Id<'sys_user'>, line: RunLine) => {
		const key = JSON.stringify([owner, line.currency, line.subject]);
		const held = owed.get(key) ?? { owner, line, due: ZERO, paid: ZERO };
		owed.set(key, held);
		return held;
	};
	for (const { owner, line } of monthLines(period, receipts, exceptions)) {
		if (line.amount === null || waits(line.subject)) continue;
		const held = at(owner, line);
		held.due = BigDecimal.sum(held.due, decimal(line.amount));
	}
	for (const { owner, amount, ...before } of paid) {
		if (waits(before.subject)) continue;
		const held = at(owner, { ...NO_DETAIL, ...before, status: 'adjustment', period, amount });
		held.paid = BigDecimal.sum(held.paid, decimal(amount));
	}
	return [
		...unresolved.map(lineOf),
		...[...owed.values()].flatMap(({ owner, line, due, paid }) => {
			const difference = BigDecimal.subtract(due, paid);
			if (BigDecimal.isZero(difference)) return [];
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
						paid_before: Decimal.text(paid, digits),
						amount: Decimal.text(difference, digits)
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
	const balance = BigDecimal.sumAll(
		[statement.earned, statement.adjustments, statement.carried_in].map(decimal)
	);
	const owes = BigDecimal.isNegative(balance);
	const said = (amount: BigDecimal.BigDecimal) => Decimal.text(amount, digits);
	return {
		amount: said(owes ? ZERO : balance),
		carried_out: said(owes && active ? balance : ZERO),
		to_recover: said(owes && !active ? BigDecimal.negate(balance) : ZERO)
	};
}
