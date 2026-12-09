import { automation } from '@norbital-ai/fuselage';
import { bookRequests } from '../lib/booking.js';
import { targetOf } from '../lib/dispatch.js';

export default automation({
	description:
		'Books follow-up portal requests at the time each customer asked for, where a qualified provider is now free. The others stay in follow-up with the reason.',
	input: {
		targets: { kind: 'rows', of: 'booking_requests' }
	},
	output: { kind: 'object', fields: { booked: { kind: 'int' }, waiting: { kind: 'int' } } },
	policies: ['operations'],
	run: function* ({ targets }, ctx) {
		if (targets.some((r) => r.status !== 'follow_up'))
			return yield* ctx.refuse('errors.request_not_follow_up');
		const { unbooked } = yield* bookRequests(targets, ctx);
		if (unbooked.length > 0)
			yield* ctx.act({
				'booking_requests.update': unbooked.map(({ request, reason }) => ({
					target: targetOf(request),
					set: { outcome: reason }
				}))
			});
		return { booked: targets.length - unbooked.length, waiting: unbooked.length };
	}
});
