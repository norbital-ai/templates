import { automation } from '@norbital-ai/fuselage';
import { bookRequests } from '../service/booking/io.ts';
import { targetOf } from '../service/dispatch/+service.ts';

export default automation({
	description: 'automations.booking_requests_convert.description',
	input: {
		targets: { kind: 'rows', of: 'booking_requests' }
	},
	output: { kind: 'object', fields: { booked: { kind: 'int' }, waiting: { kind: 'int' } } },
	policies: ['operations_automation'],
	starters: ['operations'],
	run: function* ({ targets }, ctx) {
		if (targets.some((r) => r.status !== 'follow_up'))
			return yield* ctx.refuse('errors.request_not_follow_up');
		const { unbooked } = yield* bookRequests(targets, ctx);
		if (unbooked.length > 0)
			yield* ctx.update.booking_requests(
				unbooked.map(({ request, reason }) => ({
					target: targetOf(request),
					set: { outcome: reason }
				}))
			);
		return { booked: targets.length - unbooked.length, waiting: unbooked.length };
	}
});
