import { automation } from '@norbital-ai/fuselage';
import { planRebookings } from '../lib/appointment-recovery.js';

export default automation({
	mode: 'call',
	description: 'automations.appointments_rebook.description',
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
			yield* ctx.transaction([
				ctx.update.appointments(updates),
				...(notices.length > 0 ? [ctx.create.customer_notices(notices)] : [])
			]);
	}
});
