import type { PageContext } from '@norbital-ai/fuselage/page';
import {
	accountsOf,
	latestLeft
} from '../../../data/model/employee_profile/employee_balance/service/core.js';
import { loansOf, owing } from '../../../data/model/entry/loan_catalog_entry/service/loan_owed.js';
import type { PersonRead, StintRow } from './person_read.svelte.js';

/**
 * What a stint's last day finds, live: the annual leave that is left, and what each loan standing on the stint still
 * owes on that day, read and worked out as the stint's own write will (`loansOf`, `owing`). Call during component
 * initialisation.
 */
type LastDayCtx = PageContext<
	'manager' | 'entity_hr_controller' | 'hr_controller' | 'hr_manager' | '$approval'
>;

export function lastDayOf(
	ctx: Pick<LastDayCtx, 'query'>,
	read: PersonRead,
	stint: StintRow,
	day: () => string | null
) {
	const asks = loansOf([stint.id], [stint.employee_id]);
	const balance = ctx.query.employee_balance({
		name: 'row',
		where: { employee_id: { eq: stint.employee_id } },
		limit: 1
	});
	const runs = ctx.query.payroll_run(asks.payroll_run);
	const payslips = ctx.query.payslip(asks.payslip);
	const entries = ctx.query.loan_catalog_entry(asks.loan_catalog_entry);
	const repayments = ctx.query.loan_catalog_entry_repayment(asks.loan_catalog_entry_repayment);
	const held = $derived(
		runs.current === undefined ||
			payslips.current === undefined ||
			entries.current === undefined ||
			repayments.current === undefined
			? undefined
			: {
					payroll_run: runs.current,
					payslip: payslips.current,
					loan_catalog_entry: entries.current,
					loan_catalog_entry_repayment: repayments.current
				}
	);
	const loans = $derived.by(() => {
		const last = day();
		// a loan carried here left repayments on the stints that paid them: each is read against its own last day
		return held === undefined || last === null
			? []
			: owing(held, (id) =>
					id === stint.id
						? last
						: (read.stints.find((row) => row.id === id)?.effective_range.to ?? null)
				);
	});
	return {
		get ready() {
			return held !== undefined && balance.current !== undefined;
		},
		get leaveDays() {
			return latestLeft(accountsOf(balance.current?.rows[0]?.account), 'leave', 'ANNUAL_LEAVE');
		},
		get loans() {
			return loans;
		}
	};
}
