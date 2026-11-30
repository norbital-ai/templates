import { automation } from '@norbital-ai/fuselage';
import { bookService } from '../lib/booking.js';
import { REPEATS } from '../lib/matching.js';

export default automation({
	description:
		'Books a service once or recurring with travel-aware provider matching. Every occurrence must find a qualified provider; otherwise nothing is booked.',
	input: {
		customer: { kind: 'ref', to: 'customers' },
		service: { kind: 'ref', to: 'services', where: { active: { eq: true } } },
		preference: { kind: 'enum', values: ['any', 'preferred'] },
		providers: { kind: 'ref', to: 'providers', many: true, max_items: 5, optional: true },
		start: { kind: 'instant' },
		repeat: { kind: 'enum', values: REPEATS },
		appointments: { kind: 'int', min: 1, max: 26, optional: true },
		notes: { kind: 'text', optional: true },
		address: { kind: 'text', max: 500, optional: true },
		location: { kind: 'point', optional: true }
	},
	output: {
		kind: 'object',
		fields: {
			booking: { kind: 'ref', to: 'bookings' },
			assigned: { kind: 'int' },
			unassigned: { kind: 'int' }
		}
	},
	policies: ['operations'],
	run: function* (input, ctx) {
		return yield* bookService(input, ctx);
	}
});
