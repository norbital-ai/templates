import { automation, type WriteInput, type CreateInput } from '@norbital-ai/fuselage';
import { DateTime } from 'effect';
import { settingsOf } from '../service/dispatch/io.ts';
import { customersOf } from '../service/recovery/io.ts';
import { formatCustomerNotice } from '../service/pool/io.ts';

export default automation({
	mode: 'call',
	description: 'automations.appointments_cancel.description',
	input: {
		targets: { kind: 'rows', of: 'appointments' }
	},
	policies: ['operations_automation'],
	starters: ['operations'],
	run: function* ({ targets }, ctx) {
		const { free_change_hours } = yield* settingsOf(ctx);
		const cutoff = DateTime.add(DateTime.makeUnsafe(ctx.now), { hours: free_change_hours });
		const updates: Extract<WriteInput<'appointments.update'>, readonly unknown[]>[number][] = [];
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
					...formatCustomerNotice(
						{ kind: 'appointment_cancelled', number: a.number, start: a.slot.start },
						ctx.tz
					)
				});
		}
		if (updates.length > 0)
			yield* ctx.transaction([
				ctx.update.appointments(updates),
				...(notices.length > 0 ? [ctx.create.customer_notices(notices)] : [])
			]);
	}
});
