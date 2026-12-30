import { automation } from '@norbital-ai/fuselage';
import { planRebookings, type Rebooking } from '../service/recovery/io.ts';

export default automation({
	mode: 'call',
	description: 'automations.appointments_rebook.description',
	input: {
		targets: { kind: 'rows', of: 'appointments' },
		start: { kind: 'instant', optional: true },
		provider: { kind: 'ref', to: 'providers', optional: true },
		accept_proposal: { kind: 'bool', optional: true }
	},
	policies: ['operations_automation'],
	starters: ['operations'],
	run: function* ({ start, provider, accept_proposal, targets }, ctx) {
		const rebookings: Rebooking[] = [];
		for (const appointment of targets) {
			if (accept_proposal === true) {
				if (
					appointment.status !== 'scheduled' ||
					appointment.proposed_provider === null ||
					appointment.proposed_slot === null
				)
					return yield* ctx.refuse('errors.no_recommendation');
				rebookings.push({
					appointment,
					start: appointment.proposed_slot.start,
					provider: appointment.proposed_provider
				});
			} else {
				rebookings.push({
					appointment,
					...(start == null ? {} : { start }),
					...(provider == null ? {} : { provider })
				});
			}
		}
		const { updates, notices } = yield* planRebookings(rebookings, ctx);
		if (updates.length > 0)
			yield* ctx.transaction([
				ctx.update.appointments(updates),
				...(notices.length > 0 ? [ctx.create.customer_notices(notices)] : [])
			]);
	}
});
