import { automation, type ActInput, type CreateInput } from '@norbital-ai/fuselage';
import { DateTime } from 'effect';
import { settingsOf } from '../lib/dispatch.js';
import { formatInstant } from '../lib/format.js';
import { customersOf } from '../lib/appointment-recovery.js';

export default automation({
	mode: 'call',
	description:
		'Cancels one or more scheduled appointments; cancellations inside the free-change cutoff are marked late.',
	input: {
		targets: { kind: 'rows', of: 'appointments' }
	},
	policies: ['operations'],
	run: function* ({ targets }, ctx) {
		const { free_change_hours } = yield* settingsOf(ctx);
		const cutoff = DateTime.add(DateTime.makeUnsafe(ctx.now), { hours: free_change_hours });
		const updates: Extract<ActInput<'appointments.update'>, readonly unknown[]>[number][] = [];
		const notices: CreateInput<'customer_notices'>[] = [];
		for (const a of targets)
			if (a.status !== 'scheduled') return yield* ctx.refuse('errors.cancel_not_scheduled');
		const customers = yield* customersOf(
			ctx,
			targets.map((a) => a.booking)
		);
		for (const a of targets) {
			updates.push({
				target: a,
				set: {
					status: 'cancelled',
					attention: 'none',
					late_cancellation: DateTime.isLessThan(DateTime.makeUnsafe(a.slot.start), cutoff)
				}
			});
			const customer = customers.get(a.booking);
			if (customer !== undefined)
				notices.push({
					customer,
					appointment: a.id,
					subject: `Appointment ${a.number} cancelled`,
					body: `Your appointment on ${formatInstant(a.slot.start, ctx.tz)} has been cancelled.`
				});
		}
		if (updates.length > 0)
			yield* ctx.act({
				'appointments.update': updates,
				...(notices.length > 0 ? { 'customer_notices.create': notices } : {})
			});
	}
});
