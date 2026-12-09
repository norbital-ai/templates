import { automation } from '@norbital-ai/fuselage';
import { targetOf } from '../lib/dispatch.js';
import { ownAppointments, sameDays } from '../lib/appointment-recovery.js';

export default automation({
	description: 'The provider confirms they will work their scheduled appointments for the day.',
	input: {
		targets: { kind: 'ref', to: 'appointments', many: true, min_items: 1 }
	},
	policies: ['provider_shift'],
	run: function* ({ targets }, ctx) {
		yield* ownAppointments(ctx, targets);
		const { rows: targetsOf } = (yield* ctx.query({
			appointments: {
				output: 'provider',
				where: { id: { in: targets } },
				limit: targets.length + 1
			}
		})).appointments;
		if (targetsOf.length !== targets.length)
			return yield* ctx.refuse('errors.unreadable', { field: 'targets' });
		const days = yield* sameDays(ctx, targetsOf);
		if (days.length > 0)
			yield* ctx.act({
				'appointments.update': days.map((row) => ({
					target: targetOf(row),
					set: { shift_check: 'confirmed' as const }
				}))
			});
	}
});
