import { PlainDate, type Id, type WriteInput } from '@norbital-ai/fuselage';
import { BigDecimal, Effect } from 'effect';
import {
	Refusal,
	addMonths,
	getErrorMessage,
	jsonObject
} from '../../../../../service/foundation/+service.js';
import type { Reader } from '../../../../../service/reads/io.js';
import { lawOn } from '../../../jurisdiction/service/law.js';
import { buildLoanSchedule, type LoanScheduleRepayment } from './loan_schedule.js';
import { closedCycles, closedTo, loansOf, owedOf, owing, type Cycles } from './loan_owed.js';

export { closedCycles, closedTo, loansOf, owedOf, owing, type Cycles };

type Person = Id<'employee_profile'>;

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
