import { automation } from '@norbital-ai/fuselage';
import { answerShift, ownAppointments } from '../lib/appointment-recovery.js';

export default automation({
	mode: 'call',
	description: 'The provider confirms they will work their scheduled appointments for the day.',
	input: {
		targets: { kind: 'ref', to: 'appointments', many: true, min_items: 1 }
	},
	policies: ['provider_shift'],
	run: function* (input, ctx) {
		yield* ownAppointments(ctx, input.targets);
		yield* answerShift('confirmed')(input, ctx);
	}
});
