import { PlainDate, type Id, type QueryAnswer, type WriteInput } from '@norbital-ai/fuselage';
import { BigDecimal, Effect } from 'effect';
import { addMonths, getErrorMessage, jsonObject, Refusal } from '../../../../../lib/foundation.js';
import type { Reader } from '../../../../../lib/reads.js';
import { lawOn } from '../../../jurisdiction/service/law.js';
import { attendanceOf } from '../../../payroll_run/service/pay_cycle.js';
import { buildLoanSchedule, type LoanScheduleRepayment } from './loan_schedule.js';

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

/**
 * What a last day set or moved does to the loans standing on its stint, as rows the stint's own write carries: what the
 * stint's `ending` records, and nothing worked out from dates or from the person's other stints. A transfer takes each
 * loan still owed to the stint that continues it, with its open repayments. An exit that names the stint under another
 * law its loans are opened again on (`loans_to`) moves there each loan whose code that law has a row of: what is owed
 * is spread again by the month from that stint's first day to the end of the loan's period, or over a year where the
 * period has run out. Every other loan of an exit is settled: final pay takes what is owed whole, on the last day, in
 * place of the open repayments. The statute leaves final pay out of the monthly cap, what it cannot cover is carried on
 * the last payslip, and the run that pays it names it in one task.
 */
export const loansOnLastDay = Effect.fnUntraced(function* (
	read: Reader,
	ended: readonly { readonly id: Id<'employment'>; readonly employee_id: Person }[]
) {
	if (ended.length === 0) return {};
	const people = [...new Set(ended.map((stint) => stint.employee_id))];
	const loans = loansOf(
		ended.map((stint) => stint.id),
		people
	);
	const held = yield* Effect.all(
		{
			// the person's stints as this write leaves them: a transfer starts the next in the same act
			employment: read.employment({
				name: 'payroll',
				where: { employee_id: { in: people } },
				limit: 10000,
				as_of: 'write'
			}),
			loan_catalog_entry: read.loan_catalog_entry(loans.loan_catalog_entry),
			loan_catalog_entry_repayment: read.loan_catalog_entry_repayment(
				loans.loan_catalog_entry_repayment
			),
			payroll_run: read.payroll_run(loans.payroll_run),
			payslip: read.payslip(loans.payslip)
		},
		{ concurrency: 'unbounded' }
	);
	const stints = new Map(held.employment.rows.map((stint) => [stint.id, stint]));
	type Stint = (typeof held.employment.rows)[number];
	const owed = owing(held, (stint) => stints.get(stint)?.effective_range.to ?? null).flatMap(
		(item) => {
			const stint = stints.get(item.loan.employment_id);
			const last = stint?.effective_range.to;
			const ending = stint?.ending;
			if (stint === undefined || last == null || ending == null) return [];
			const named = ending.kind === 'transfer' ? ending.to : ending.loans_to;
			const next = named == null ? undefined : stints.get(named);
			return [{ ...item, stint, last, kind: ending.kind, next }];
		}
	);
	// the law each move across laws opens its loans under, read only where one is asked for
	const across = owed.flatMap((item) =>
		item.kind === 'exit' && item.next !== undefined ? [item.next] : []
	);
	const laws = yield* lawOn(
		read,
		across.map((next) => ({ entity: next.entity_id, on: next.effective_range.from }))
	);
	type Plan = (typeof owed)[number] &
		(
			| { readonly goes: 'final_pay' }
			| { readonly goes: 'carried'; readonly next: Stint }
			| {
					readonly goes: 'reopened';
					readonly next: Stint;
					readonly until: PlainDate;
					readonly schedule: readonly LoanScheduleRepayment[];
			  }
		);
	const plans = yield* Effect.try({
		try: () =>
			owed.map((item): Plan => {
				const { loan, next } = item;
				if (next === undefined) return { ...item, goes: 'final_pay' };
				if (item.kind === 'transfer') return { ...item, next, goes: 'carried' };
				// the loan keeps its code where the law it moves under has a row of it
				const law = laws[across.indexOf(next)];
				if (law?.rows.loan_catalog.some((row) => row.code === loan.catalog_code) !== true)
					return { ...item, goes: 'final_pay' };
				const first = next.effective_range.from;
				const until =
					loan.repayment_period.to !== null && loan.repayment_period.to > first
						? loan.repayment_period.to
						: addMonths(first, 12);
				return {
					...item,
					next,
					goes: 'reopened',
					until,
					schedule: buildLoanSchedule({
						principal: BigDecimal.toNumberUnsafe(item.owed),
						from: first,
						to: until,
						repayments: []
					}).create
				};
			}),
		catch: (error) => new Refusal({ message: getErrorMessage(error) })
	});
	const targetOf = <I extends string>(row: { readonly id: I; readonly revision: number }) => ({
		id: row.id,
		revision: row.revision
	});
	return {
		loan_catalog_entry: {
			update: plans.flatMap((plan): WriteInput<'loan_catalog_entry.update'> => {
				const target = targetOf(plan.loan);
				const gone = { repayments: { delete: plan.open.map(targetOf) } };
				if (plan.goes === 'carried') return [{ target, set: { employment_id: plan.next.id } }];
				if (plan.goes === 'reopened')
					return [
						{
							target,
							set: {
								employment_id: plan.next.id,
								repayment_period: { from: plan.loan.repayment_period.from, to: plan.until },
								...gone
							}
						}
					];
				return plan.open.length > 0 ? [{ target, set: gone }] : [];
			})
		},
		loan_catalog_entry_repayment: {
			create: plans.flatMap((plan) =>
				plan.goes === 'carried'
					? []
					: plan.goes === 'reopened'
						? plan.schedule.map((row) => ({
								employment_id: plan.next.id,
								loan_id: plan.loan.id,
								amount: BigDecimal.format(BigDecimal.fromNumberUnsafe(row.amount)),
								paid_on: PlainDate.unsafe(row.paid_on)
							}))
						: [
								{
									employment_id: plan.stint.id,
									loan_id: plan.loan.id,
									amount: BigDecimal.format(plan.owed),
									paid_on: plan.last,
									kind: 'FINAL_SETTLEMENT' as const
								}
							]
			),
			update: plans.flatMap((plan) =>
				plan.goes === 'carried'
					? plan.open.map((row) => ({
							target: targetOf(row),
							set: { employment_id: plan.next.id }
						}))
					: []
			)
		}
	};
});
