import { automation, new_id } from '@norbital-ai/fuselage';
import { bookService } from '../lib/booking.js';
import { targetOf } from '../lib/dispatch.js';
import { REPEATS } from '../lib/matching.js';

export default automation({
	mode: 'call',
	description:
		'Books a service once or recurring with travel-aware provider matching, settling the portal request it answers. Every occurrence must find a qualified provider; otherwise nothing is booked.',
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
		location: { kind: 'point', optional: true },
		request: { kind: 'ref', to: 'booking_requests', optional: true }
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
		if (input.request == null) return yield* bookService(input, ctx);
		const [request] = (yield* ctx.query({
			booking_requests: {
				where: { id: { eq: input.request }, status: { eq: 'follow_up' } },
				fields: ['revision'],
				limit: 1
			}
		})).booking_requests.rows;
		if (request === undefined)
			return yield* ctx.refuse('errors.request_not_follow_up', { field: 'request' });
		const booking = new_id('bookings');
		return yield* bookService(input, ctx, {
			id: booking,
			request: [{ target: targetOf(request), set: { status: 'booked', booking, outcome: null } }]
		});
	}
});
