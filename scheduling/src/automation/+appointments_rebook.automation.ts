import { automation } from '@norbital-ai/fuselage';
import { planRebookings } from '../lib/appointment-recovery.js';

export default automation({
	mode: 'call',
	description:
		'Reassigns or reschedules an appointment to a feasible start and provider; recovery flows can bypass the customer change cutoff.',
	input: {
		targets: { kind: 'rows', of: 'appointments' },
		start: { kind: 'instant', optional: true },
		provider: { kind: 'ref', to: 'providers', optional: true }
	},
	policies: ['operations'],
	run: function* ({ start, provider, targets }, ctx) {
		const { updates, notices } = yield* planRebookings(
			targets.map((appointment) => ({
				appointment,
				...(start == null ? {} : { start }),
				...(provider == null ? {} : { provider })
			})),
			ctx
		);
		if (updates.length > 0)
			yield* ctx.act({
				'appointments.update': updates,
				...(notices.length > 0 ? { 'customer_notices.create': notices } : {})
			});
	}
});
