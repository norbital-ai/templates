import { automation } from '@norbital-ai/fuselage';
import { answerShift, ownAppointments } from '../service/recovery/io.ts';

export default automation({
	mode: 'call',
	description: 'automations.appointments_answer_shift.description',
	input: {
		targets: { kind: 'ref', to: 'appointments', many: true, min_items: 1 },
		answer: { kind: 'enum', values: ['confirmed', 'declined'] }
	},
	policies: ['provider_shift'],
	starters: ['operations', 'provider'],
	run: function* ({ targets, answer }, ctx) {
		if (!ctx.starter?.policies.includes('operations')) yield* ownAppointments(ctx, targets);
		yield* answerShift(answer)({ targets }, ctx);
	}
});
