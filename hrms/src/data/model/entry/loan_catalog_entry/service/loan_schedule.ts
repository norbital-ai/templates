import { BigDecimal, DateTime } from 'effect';

/**
 * A loan repayment schedule is a small state machine:
 * `NO_TERMS` (no positive principal or period) → `READY` (terms valid, nothing generated) →
 * `GENERATED` (open installments) → `SEALED` (a payroll run captured the loan or an installment).
 * Sealed installments are never rewritten; regeneration only fills the unpaid months around them.
 */
export type LoanScheduleRepayment = {
	readonly id?: string;
	readonly amount: number;
	readonly paid_on: string;
	readonly payroll_run_id?: string | null;
};

export type LoanScheduleInput = {
	readonly principal: number;
	readonly from: string;
	readonly to: string;
	readonly repayments: readonly LoanScheduleRepayment[];
};

export type LoanScheduleState = 'NO_TERMS' | 'READY' | 'GENERATED' | 'SEALED';

/**
 * What a replacement contract does with an outstanding loan. A same-jurisdiction replacement
 * carries it untouched; otherwise it transfers by catalogue code when the target has one, else
 * it settles from the old contract's final pay.
 */
export type LoanDisposition = 'CARRY' | 'SETTLE' | 'TRANSFER';

export const loanDisposition = (input: {
	readonly carry: boolean;
	readonly settle: boolean;
	readonly targetCatalog: boolean;
}): LoanDisposition =>
	input.carry ? 'CARRY' : input.settle || !input.targetCatalog ? 'SETTLE' : 'TRANSFER';

/** The reference of the repayment that settles a leaver's loan from final pay. */
export const FINAL_SETTLEMENT = 'Final settlement';

/**
 * Why a repayment may not be written, if it may not: it is repaid by the stint and the company its loan stands under.
 * The loan is the row as the write leaves it.
 */
export const repaymentProblem = (
	repayment: { readonly employment_id: unknown; readonly entity_id: unknown },
	loan: { readonly employment_id: unknown; readonly entity_id: unknown } | undefined
): string | undefined =>
	loan !== undefined &&
	(String(repayment.employment_id) !== String(loan.employment_id) ||
		String(repayment.entity_id) !== String(loan.entity_id))
		? 'A repayment belongs to the employment and company of its loan.'
		: undefined;

export type LoanScheduleProblem =
	| 'principal'
	| 'period'
	| 'amount'
	| 'date'
	| 'outside'
	| 'duplicate'
	| 'total'
	| 'sealed_exceeds'
	| 'no_dates';

const month = (day: string) => day.slice(0, 7);
const validDay = (day: string) => /^\d{4}-\d{2}-\d{2}$/.test(day);
// a positive amount in whole cents
const validMoney = (value: number) =>
	Number.isFinite(value) && value > 0 && BigDecimal.fromNumberUnsafe(value).scale <= 2;

export const loanScheduleState = (input: LoanScheduleInput): LoanScheduleState => {
	if (
		!validMoney(input.principal) ||
		!validDay(input.from) ||
		!validDay(input.to) ||
		input.to < input.from
	)
		return 'NO_TERMS';
	if (input.repayments.some((row) => row.payroll_run_id != null)) return 'SEALED';
	return input.repayments.length > 0 ? 'GENERATED' : 'READY';
};

const termsProblems = (input: LoanScheduleInput): LoanScheduleProblem[] => {
	const problems: LoanScheduleProblem[] = [];
	if (!validMoney(input.principal)) problems.push('principal');
	if (!validDay(input.from) || !validDay(input.to) || input.to < input.from)
		problems.push('period');
	return problems;
};

/** Problems in the terms, or in manually edited installments. */
export const loanScheduleProblems = (input: LoanScheduleInput): readonly LoanScheduleProblem[] => {
	const problems = termsProblems(input);
	const seen = new Set<string>();
	for (const row of input.repayments) {
		if (!validMoney(row.amount)) problems.push('amount');
		if (!validDay(row.paid_on)) {
			problems.push('date');
			continue;
		}
		const key = month(row.paid_on);
		if (seen.has(key)) problems.push('duplicate');
		seen.add(key);
		if (problems.includes('period')) continue;
		if (key < month(input.from) || key > month(input.to)) problems.push('outside');
	}
	if (problems.length === 0) {
		const total = BigDecimal.sumAll(
			input.repayments.map((row) => BigDecimal.fromNumberUnsafe(row.amount))
		);
		const principal = BigDecimal.fromNumberUnsafe(input.principal);
		const sealed = input.repayments.some((row) => row.payroll_run_id != null);
		if (BigDecimal.isGreaterThan(total, principal) && sealed) problems.push('sealed_exceeds');
		else if (!BigDecimal.equals(total, principal)) problems.push('total');
	}
	return [...new Set(problems)];
};

/**
 * Build the next schedule. Sealed rows stay exactly as they are and are deducted from the principal;
 * every open row is replaced. Returns the rows to create and the open rows to delete.
 */
export const buildLoanSchedule = (
	input: LoanScheduleInput
): { readonly create: readonly LoanScheduleRepayment[]; readonly remove: readonly string[] } => {
	const problems = termsProblems(input);
	if (problems.length > 0) throw new Error(`Loan terms are invalid: ${problems.join(', ')}.`);
	const locked = input.repayments.filter((row) => row.payroll_run_id != null);
	const remaining = BigDecimal.subtract(
		BigDecimal.fromNumberUnsafe(input.principal),
		BigDecimal.sumAll(locked.map((row) => BigDecimal.fromNumberUnsafe(row.amount)))
	);
	if (BigDecimal.isNegative(remaining))
		throw new Error('Sealed repayments exceed the principal amount.');
	const taken = new Set(locked.map((row) => month(row.paid_on)));
	// monthly installments from the first month through the last, the remainder in the final months
	const first = DateTime.startOf(DateTime.makeUnsafe(input.from), 'month');
	const dates = Array.from({ length: 601 }, (_, index) =>
		DateTime.formatIsoDate(DateTime.add(first, { months: index }))
	).filter((day) => month(day) <= month(input.to) && !taken.has(month(day)));
	if (BigDecimal.isPositive(remaining) && dates.length === 0)
		throw new Error('The repayment period has no unpaid months.');
	if (BigDecimal.isZero(remaining))
		return {
			create: [],
			remove: input.repayments.flatMap((row) =>
				row.payroll_run_id == null && row.id != null ? [row.id] : []
			)
		};
	// whole cents each, the cents left over one each on the last months
	const base = BigDecimal.scale(
		BigDecimal.round(BigDecimal.divideUnsafe(remaining, BigDecimal.make(BigInt(dates.length), 0)), {
			scale: 2,
			mode: 'floor'
		}),
		2
	);
	const extra = Number(
		BigDecimal.scale(
			BigDecimal.subtract(
				remaining,
				BigDecimal.multiply(base, BigDecimal.make(BigInt(dates.length), 0))
			),
			2
		).value
	);
	// fewer cents than months: the months no cent reaches take no instalment
	const create = dates.flatMap((day, index) => {
		const amount =
			index >= dates.length - extra ? BigDecimal.sum(base, BigDecimal.make(1n, 2)) : base;
		return BigDecimal.isZero(amount)
			? []
			: [{ amount: BigDecimal.toNumberUnsafe(amount), paid_on: day, payroll_run_id: null }];
	});
	return {
		create,
		remove: input.repayments.flatMap((row) =>
			row.payroll_run_id == null && row.id != null ? [row.id] : []
		)
	};
};

/**
 * A new loan's instalments as its create nests them (`repayments`), so the loan and its schedule are one write: the
 * principal monthly over the period, each under the loan's company and stint (`under`).
 */
export const newLoanRepayments = <
	U extends { readonly entity_id: unknown; readonly employment_id: unknown }
>(
	under: U,
	terms: { readonly principal: number; readonly from: string; readonly to: string }
) =>
	buildLoanSchedule({ ...terms, repayments: [] }).create.map((row) => ({
		...under,
		amount: new Intl.NumberFormat('en', { useGrouping: false, maximumFractionDigits: 20 }).format(
			row.amount
		),
		paid_on: row.paid_on
	}));
