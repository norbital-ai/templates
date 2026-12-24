import type { ActInput, Id, ReadAnswer } from '@norbital-ai/fuselage';
import { BigDecimal, Effect } from 'effect';
import { addDays, jsonObject } from '../../../../../lib/foundation.js';
import type { Reader } from '../../../../../lib/reads.js';
import { attendanceOf } from '../../../payroll_run/service/pay_cycle.js';

type Person = Id<'employee_profile'>;

/** The closed cycles that paid these people, each with its pay group's schedule and the stints it paid. */
export const closedCycles = (people: readonly Person[]) =>
	({
		where: {
			state: { eq: 'CLOSED' },
			kind: { eq: 'ON_CYCLE' },
			payslips: { some: { employee_id: { in: people } } }
		},
		fields: ['salary_coverage'],
		limit: 10000,
		as_of: 'approved',
		pay_group_id: { fields: ['payment_schedule'] },
		payslips: { where: { employee_id: { in: people } }, fields: ['employment_id'], limit: 10000 }
	}) as const;
type Cycles = ReadAnswer<{ payroll_run: ReturnType<typeof closedCycles> }>['payroll_run']['rows'];

/**
 * How far closed months reach into a stint: each closed cycle that paid it reaches its attendance cutoff, or the
 * stint's last day where that falls in the cycle or before it. A repayment dated up to there is repaid, whichever run
 * it names.
 */
export const closedTo = (cycles: Cycles, stint: string, last: string | null): string =>
	cycles
		.filter(({ payslips }) => payslips.some((slip) => slip.employment_id === stint))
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
 * What a last day set or moved does to the loans standing on its stint, as rows the stint's own write carries. Each
 * loan is read against what closed months took of it: the principal less the repayments they reached is still owed,
 * and the repayments they have not reached are open. Where a stint of the person goes on the day after under the same
 * law (a transfer), a loan still owed moves there with its open repayments. Otherwise final pay takes what is owed
 * whole, on the last day, in place of the open repayments: the statute leaves final pay out of the monthly cap, what
 * it cannot cover is carried on the last payslip, and the run that pays it names it in one task.
 */
export const loansOnLastDay = Effect.fnUntraced(function* (
	read: Reader,
	ended: readonly { readonly id: Id<'employment'>; readonly employee_id: Person }[]
) {
	if (ended.length === 0) return {};
	const people = [...new Set(ended.map((stint) => stint.employee_id))];
	const theirs = { employment_id: { in: ended.map((stint) => stint.id) } };
	const held = yield* read({
		// the person's stints as this write leaves them: a transfer starts the next in the same act
		employment: {
			where: { employee_id: { in: people } },
			fields: ['employee_id', 'entity_id', 'effective_range'],
			limit: 10000,
			as_of: 'act'
		},
		entity: { fields: ['settings_code'], limit: 10000 },
		loan_catalog_entry: {
			where: theirs,
			fields: ['revision', 'employment_id', 'quantity'],
			limit: 10000
		},
		// a loan carried here left behind, on the stint that paid them, the repayments taken there
		loan_catalog_entry_repayment: {
			where: { loan_id: { is: theirs } },
			fields: ['revision', 'employment_id', 'loan_id', 'amount', 'paid_on'],
			limit: 10000
		},
		payroll_run: closedCycles(people)
	});
	const lawOf = new Map(held.entity.rows.map((row) => [row.id, row.settings_code]));
	const reach = new Map(
		held.employment.rows.map((stint) => [
			stint.id,
			closedTo(held.payroll_run.rows, stint.id, stint.effective_range.to)
		])
	);
	const plans = held.employment.rows.flatMap((stint) => {
		const last = stint.effective_range.to;
		if (last === null || !ended.some((row) => row.id === stint.id)) return [];
		const next = held.employment.rows.find(
			(other) =>
				other.employee_id === stint.employee_id &&
				other.effective_range.from === addDays(last, 1) &&
				lawOf.get(other.entity_id) === lawOf.get(stint.entity_id)
		);
		return held.loan_catalog_entry.rows.flatMap((loan) => {
			if (loan.employment_id !== stint.id) return [];
			const rows = held.loan_catalog_entry_repayment.rows.filter((row) => row.loan_id === loan.id);
			const taken = rows.filter(
				(row) => row.paid_on != null && row.paid_on <= (reach.get(row.employment_id) ?? '')
			);
			const owed = owedOf(loan.quantity, taken);
			return BigDecimal.isPositive(owed)
				? [
						{
							stint,
							last,
							next,
							owed,
							loan: { id: loan.id, revision: loan.revision },
							open: rows
								.filter((row) => !taken.includes(row))
								.map(({ id, revision }) => ({ id, revision }))
						}
					]
				: [];
		});
	});
	return {
		loan_catalog_entry: {
			update: plans.flatMap(({ loan, open, next }): ActInput<'loan_catalog_entry.update'> =>
				next !== undefined
					? [{ target: loan, set: { entity_id: next.entity_id, employment_id: next.id } }]
					: open.length > 0
						? [{ target: loan, set: { repayments: { delete: open } } }]
						: []
			)
		},
		loan_catalog_entry_repayment: {
			create: plans.flatMap(({ stint, last, next, owed, loan }) =>
				next !== undefined
					? []
					: [
							{
								entity_id: stint.entity_id,
								employment_id: stint.id,
								loan_id: loan.id,
								amount: BigDecimal.format(owed),
								paid_on: last,
								kind: 'FINAL_SETTLEMENT' as const
							}
						]
			),
			update: plans.flatMap(({ open, next }) =>
				next === undefined
					? []
					: open.map((target) => ({
							target,
							set: { entity_id: next.entity_id, employment_id: next.id }
						}))
			)
		}
	};
});
