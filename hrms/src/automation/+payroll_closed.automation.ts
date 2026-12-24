import { automation } from '@norbital-ai/fuselage';
import { Effect } from 'effect';
import { idsOf, queryRows } from '../lib/reads.js';
import { ledgerKey } from '../data/model/employee_profile/employee_balance/service/core.js';
import { syncLatePosted } from '../data/model/employee_profile/employee_balance/service/service.js';

/**
 * What every close needs for the leave of the people it paid, in a step of its own: the close itself starts it, so a
 * law's effect that fails on the data stops none of it. (`payroll_calculation` listens to the same close for the drafts
 * that hold them.) It only asks the ledger's sync to look again, so running it again changes nothing.
 */
export default automation({
	description: 'automations.payroll_closed.description',
	on: [
		{
			model: 'payroll_run',
			verbs: ['update'],
			changed: ['state'],
			where: { state: { eq: 'CLOSED' } }
		}
	],
	policies: ['payroll_execution'],
	run: function* (_, ctx) {
		const { trigger } = ctx;
		if (trigger.kind !== 'system' || trigger.cause !== 'write') return;
		const closed = trigger.changes.map(({ id }) => id);
		const { payslip } = yield* queryRows(ctx.query, {
			payslip: {
				where: { payroll_run_id: { in: closed } },
				fields: ['employee_id'],
				limit: 10000
			}
		});
		const employees = idsOf(
			'employee_profile',
			payslip.map((slip) => slip.employee_id)
		);
		yield* Effect.all(
			[
				// leave a run posts into a year before this one can change what carried since
				syncLatePosted(
					ctx,
					closed.map((id) => `payroll_run:${id}`)
				),
				// service bands and anniversaries move on no event of their own: a closed run looks again at whom it paid
				ctx.schedule('ledger', { employees }, { key: ledgerKey(employees) })
			],
			{ concurrency: 'unbounded' }
		);
	}
});
