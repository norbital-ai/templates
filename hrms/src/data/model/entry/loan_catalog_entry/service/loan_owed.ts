import type { Id, QueryAnswer } from '@norbital-ai/fuselage';
import { BigDecimal } from 'effect';
import { jsonObject } from '../../../../../service/foundation/+service.js';
import { attendanceOf } from '../../../payroll_run/service/pay_cycle.js';

type Person = Id<'employee_profile'>;

/** The reads of the closed cycles that paid these people, each with its pay group's schedule, and of the stints they paid. */
export const closedCycles = (people: readonly Person[]) =>
	({
		payroll_run: {
			name: 'cycles',
			where: {
				state: { eq: 'CLOSED' },
				kind: { eq: 'ON_CYCLE' },
				payslips: { some: { employee_id: { in: people } } }
			},
			omit: ['payslips'],
			limit: 10000,
			as_of: 'approved'
		},
		payslip: {
			name: 'payroll',
			where: {
				employee_id: { in: people },
				payroll_run_id: { is: { state: { eq: 'CLOSED' }, kind: { eq: 'ON_CYCLE' } } }
			},
			omit: ['breakdown'],
			limit: 10000,
			as_of: 'approved'
		}
	}) as const;
type Closed = ReturnType<typeof closedCycles>;

/** What `closedCycles` answers. */
export type Cycles = {
	readonly payroll_run: QueryAnswer<'payroll_run', Closed['payroll_run']>;
	readonly payslip: QueryAnswer<'payslip', Closed['payslip']>;
};

/**
 * How far closed months reach into a stint: each closed cycle that paid it reaches its attendance cutoff, or the
 * stint's last day where that falls in the cycle or before it. A repayment dated up to there is repaid, whichever run
 * it names.
 */
export const closedTo = (
	{ payroll_run, payslip }: Cycles,
	stint: string,
	last: string | null
): string =>
	payslip.rows
		.flatMap((slip) =>
			slip.employment_id === stint
				? payroll_run.rows.filter(({ id }) => id === slip.payroll_run_id?.id)
				: []
		)
		.map(({ salary_coverage: { from, to }, pay_group_id }) =>
			last !== null && last <= String(to)
				? last
				: attendanceOf(jsonObject(pay_group_id?.payment_schedule), { from, to: String(to) }).to
		)
		.toSorted()
		.at(-1) ?? '';

/**
 * What a loan still owes: its principal less the repayments closed months took, in exact decimals at the stored
 * amounts' own scale, never a float remainder.
 */
export const owedOf = (quantity: string, taken: readonly { readonly amount: string }[]) =>
	BigDecimal.subtract(
		BigDecimal.fromStringUnsafe(quantity),
		BigDecimal.sumAll(taken.map((row) => BigDecimal.fromStringUnsafe(row.amount)))
	);

/**
 * The reads of the loans standing on these stints with every repayment of theirs, and of the closed cycles that paid
 * these people: what `owing` reads, in a stint's own write and on the sheet that shows HR the figures before it.
 */
export const loansOf = (stints: readonly Id<'employment'>[], people: readonly Person[]) =>
	({
		loan_catalog_entry: {
			name: 'row',
			where: { employment_id: { in: stints } },
			limit: 10000
		},
		// a loan carried here left behind, on the stint that paid them, the repayments taken there
		loan_catalog_entry_repayment: {
			name: 'owed',
			where: { loan_id: { is: { employment_id: { in: stints } } } },
			limit: 10000
		},
		...closedCycles(people)
	}) as const;
type Loans = ReturnType<typeof loansOf>;

/**
 * Each loan still owed, against what closed months took of it: the principal less the repayments they reached is
 * `owed`, and the repayments they have not reached are `open`. `lastOf` is each stint's last day as it will stand.
 */
export const owing = (
	held: Cycles & {
		readonly loan_catalog_entry: QueryAnswer<'loan_catalog_entry', Loans['loan_catalog_entry']>;
		readonly loan_catalog_entry_repayment: QueryAnswer<
			'loan_catalog_entry_repayment',
			Loans['loan_catalog_entry_repayment']
		>;
	},
	lastOf: (stint: Id<'employment'>) => string | null
) =>
	held.loan_catalog_entry.rows.flatMap((loan) => {
		const rows = held.loan_catalog_entry_repayment.rows.filter(
			(row) => row.loan_id?.id === loan.id
		);
		const taken = rows.filter(
			(row) =>
				row.paid_on != null &&
				row.paid_on <= closedTo(held, row.employment_id, lastOf(row.employment_id))
		);
		const owed = owedOf(loan.quantity, taken);
		return BigDecimal.isPositive(owed)
			? [{ loan, owed, open: rows.filter((row) => !taken.includes(row)) }]
			: [];
	});
