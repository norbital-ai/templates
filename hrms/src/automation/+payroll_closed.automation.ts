import { automation } from '@norbital-ai/fuselage';
import { Effect } from 'effect';
import { idsOf, queryRows } from '../lib/reads.js';
import { ledgerKey } from '../data/model/employee_profile/employee_balance/service/core.js';
import { syncLatePosted } from '../data/model/employee_profile/employee_balance/service/service.js';
import { TAKEN_BACK } from '../data/model/payroll_run/service/reopening.js';

/**
 * What every close, and every reopening, needs for the people the run paid, in a step of its own: the write itself starts
 * it, so a law's effect that fails on the data stops none of it. (`payroll_calculation` listens to the same writes for the
 * drafts that hold them.) It asks the ledger's sync to look at their leave again, and deletes the tasks a reopening took
 * back, so running it again changes nothing.
 */
export default automation({
	description: 'automations.payroll_closed.description',
	on: [
		{
			model: 'payroll_run',
			verbs: ['update'],
			changed: ['state'],
			where: { state: { eq: 'CLOSED' } }
		},
		{ model: 'payroll_run', verbs: ['update'], where: { state: { ne: 'CLOSED' } }, enters: true }
	],
	policies: ['payroll_execution'],
	retry: { attempts: 3, backoff: '10s' },
	run: function* (_, ctx) {
		const { trigger } = ctx;
		if (trigger.kind !== 'system' || trigger.cause !== 'write') return;
		const runs = trigger.changes.map(({ id }) => id);
		const { payslip, obligation } = yield* queryRows(ctx.query, {
			obligation: {
				where: { occurrence_key: { like: `${TAKEN_BACK}%` }, state: { eq: 'OPEN' } },
				fields: ['revision'],
				limit: 10000
			},
			payslip: {
				where: { payroll_run_id: { in: runs } },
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
				obligation.length === 0
					? Effect.void
					: ctx.act({ 'obligation.delete': obligation.map((target) => ({ target })) }),
				// leave a run posts into a year before this one can change what carried since
				syncLatePosted(
					ctx,
					runs.map((id) => `payroll_run:${id}`)
				),
				// service bands and anniversaries move on no event of their own: the run looks again at whom it paid
				ctx.schedule('ledger', { employees }, { key: ledgerKey(employees) })
			],
			{ concurrency: 'unbounded' }
		);
	}
});
