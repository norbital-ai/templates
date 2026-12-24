import type { PageContext } from '@norbital-ai/fuselage/page';
import {
	accountsOf,
	latestLeft
} from '../../../data/model/employee_profile/employee_balance/service/core.js';
import {
	loansOf,
	owing
} from '../../../data/model/entry/loan_catalog_entry/service/loan_settlement.js';
import type { PersonRead, StintRow } from './person_read.svelte.js';

/**
 * What a stint's last day finds, live: the annual leave that is left, and what each loan standing on the stint still
 * owes on that day, read and worked out as the stint's own write will (`loansOf`, `owing`). Call during component
 * initialisation.
 */
export function lastDayOf(
	ctx: Pick<PageContext, 'query'>,
	read: PersonRead,
	stint: StintRow,
	day: () => string | null
) {
	const held = ctx.query({
		employee_balance: {
			where: { employee_id: { eq: stint.employee_id } },
			fields: ['account'],
			limit: 1
		},
		...loansOf([stint.id], [stint.employee_id])
	});
	const loans = $derived.by(() => {
		const found = held.current;
		const last = day();
		// a loan carried here left repayments on the stints that paid them: each is read against its own last day
		return found === undefined || last === null
			? []
			: owing(found, (id) =>
					id === stint.id
						? last
						: (read.stints.find((row) => row.id === id)?.effective_range.to ?? null)
				);
	});
	return {
		get ready() {
			return held.current !== undefined;
		},
		get leaveDays() {
			return latestLeft(
				accountsOf(held.current?.employee_balance.rows[0]?.account),
				'leave',
				'ANNUAL_LEAVE'
			);
		},
		get loans() {
			return loans;
		}
	};
}
