import { automation } from '@norbital-ai/fuselage';
import { answerShift, ownAppointments } from '../lib/appointment-recovery.js';

export default automation({
	mode: 'call',
	description: 'automations.appointments_decline_shift.description',
	input: {
		targets: { kind: 'ref', to: 'appointments', many: true, min_items: 1 }
	},
	policies: ['provider_shift'],
	run: function* (input, ctx) {
		yield* ownAppointments(ctx, input.targets);
		yield* answerShift('declined')(input, ctx);
	}
});
