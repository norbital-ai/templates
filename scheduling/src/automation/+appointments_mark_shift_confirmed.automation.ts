import { automation } from '@norbital-ai/fuselage';
import { answerShift } from '../lib/appointment-recovery.js';

export default automation({
	mode: 'call',
	description: 'automations.appointments_mark_shift_confirmed.description',
	input: {
		targets: { kind: 'ref', to: 'appointments', many: true, min_items: 1 }
	},
	policies: ['operations'],
	run: answerShift('confirmed')
});
