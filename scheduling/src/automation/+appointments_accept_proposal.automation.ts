import { automation } from '@norbital-ai/fuselage';
import { planRebookings, type Rebooking } from '../lib/appointment-recovery.js';

export default automation({
	mode: 'call',
	description:
		'Approves a recommended replacement provider after rechecking live availability and travel.',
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
			yield* ctx.act({
				'appointments.update': updates,
				...(notices.length > 0 ? { 'customer_notices.create': notices } : {})
			});
	}
});
