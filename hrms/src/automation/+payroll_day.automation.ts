import { automation } from '@norbital-ai/fuselage';
import { Effect } from 'effect';

/**
 * The day an open run is looked at is an input like any other: a day that is over is read as it went and no longer as
 * planned, and an off-cycle run pays on the day it is closed. As a company's day turns, its open runs are gone through
 * again.
 */
export default automation({
	description: 'automations.payroll_day.description',
	on: [{ cron: '0 0 * * *', zone: { model: 'entity', field: 'time_zone' } }],
	policies: ['payroll_execution'],
	// a run its own pass writes while the day reads it is read again
	retry: { attempts: 3, backoff: '10s' },
	run: function* (_, ctx) {
		const { trigger } = ctx;
		if (trigger.kind !== 'system' || trigger.cause !== 'cron') return;
		const payroll_run = yield* ctx.query.payroll_run({
			name: 'default',
			where: {
				entity_id: { is: { time_zone: { eq: trigger.zone } } },
				state: { ne: 'CLOSED' }
			},
			limit: 10_000,
			as_of: 'approved',
			omit: ['payslips', 'pay_group_id']
		});
		yield* Effect.forEach(
			payroll_run.rows,
			({ id }) => ctx.schedule('payroll_calculation', { again: id }),
			{ concurrency: 'unbounded', discard: true }
		);
	}
});
