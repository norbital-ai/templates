import { automation } from '@norbital-ai/fuselage';
import { planRebookings, type Rebooking } from '../lib/appointment-recovery.js';

export default automation({
	mode: 'call',
	description: 'automations.appointments_accept_proposal.description',
	input: {
		targets: { kind: 'rows', of: 'appointments' }
	},
	policies: ['operations'],
	run: function* ({ targets }, ctx) {
		const rebookings: Rebooking[] = [];
		for (const a of targets) {
			if (a.status !== 'scheduled' || a.proposed_provider === null || a.proposed_slot === null)
				return yield* ctx.refuse('errors.no_recommendation');
			rebookings.push({
				appointment: a,
				start: a.proposed_slot.start,
				provider: a.proposed_provider
			});
		}
		const { updates, notices } = yield* planRebookings(rebookings, ctx);
		if (updates.length > 0)
			yield* ctx.transaction([
				ctx.update.appointments(updates),
				...(notices.length > 0 ? [ctx.create.customer_notices(notices)] : [])
			]);
	}
});
