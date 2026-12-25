import { automation } from '@norbital-ai/fuselage';
import { Effect } from 'effect';
import { syncSoon } from '../data/model/employee_profile/employee_balance/service/ledger_store.js';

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
		const { payslip, obligation } = yield* Effect.all(
			{
				obligation: ctx.query.obligation({
					name: 'row',
					where: { kind: { eq: 'TAKEN_BACK' }, state: { eq: 'OPEN' } }
				}),
				payslip: ctx.query.payslip({
					name: 'payroll',
					where: { payroll_run_id: { in: runs } },
					omit: ['payroll_run_id', 'employment_id', 'breakdown']
				})
			},
			{ concurrency: 'unbounded' }
		);
		yield* Effect.all(
			[
				obligation.rows.length === 0
					? Effect.void
					: ctx.delete.obligation(obligation.rows.map((target) => ({ target }))),
				// leave a run posts into a year before this one can change what carried since, and service bands and
				// anniversaries move on no event of their own: the run looks again at whom it paid
				syncSoon(
					ctx,
					payslip.rows.map((slip) => slip.employee_id)
				)
			],
			{ concurrency: 'unbounded' }
		);
	}
});
