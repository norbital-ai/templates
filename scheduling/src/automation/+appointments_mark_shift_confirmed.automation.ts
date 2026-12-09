import { automation } from '@norbital-ai/fuselage';
import { answerShift } from '../lib/appointment-recovery.js';

export default automation({
	mode: 'call',
	description:
		'Records that the assigned provider confirmed their day with operations (by phone, say), so the shift check does not lapse.',
	input: {
		targets: { kind: 'ref', to: 'appointments', many: true, min_items: 1 }
	},
	policies: ['operations'],
	run: answerShift('confirmed')
});
