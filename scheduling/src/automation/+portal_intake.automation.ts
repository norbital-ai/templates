import { automation, msg } from '@norbital-ai/fuselage';
import { bookRequests } from '../service/booking/io.ts';
import { targetOf } from '../service/dispatch/+service.ts';
import { formatCustomerNotice } from '../service/pool/io.ts';

/**
 * Books verified customer portal requests automatically when a qualified provider is free;
 * otherwise moves the request to `follow_up` and notifies operations and the customer.
 */
export default automation({
	description: 'automations.portal_intake.description',
	input: { ids: { kind: 'ref', to: 'booking_requests', many: true, min_items: 1 } },
	policies: ['dispatch_automation'],
	run: function* ({ ids }, ctx) {
		const { rows } = yield* ctx.query.booking_requests({
			name: 'row',
			where: { id: { in: ids }, status: { eq: 'received' } },
			limit: ids.length
		});
		const { unbooked } = yield* bookRequests(rows, ctx);
		if (unbooked.length === 0) return;
		yield* ctx.transaction(
			[
				ctx.update.booking_requests(
					unbooked.map(({ request, reason }) => ({
						target: targetOf(request),
						set: { status: 'follow_up' as const, outcome: reason }
					}))
				),
				ctx.create.customer_notices(
					unbooked.map(({ request, customer }) => ({
						customer,
						...formatCustomerNotice(
							{
								kind: 'portal_follow_up',
								number: request.number,
								name: request.name,
								start: request.start
							},
							ctx.tz
						)
					}))
				)
			],
			{
				key: `intake-followup:${unbooked
					.map(({ request }) => `${request.id}:${request.revision}`)
					.sort()
					.join(',')}`
			}
		);
		yield* ctx.notify(
			unbooked.map(({ request, reason }) => ({
				title: msg('notifications.portal_intake.title', { number: request.number }),
				description: msg('notifications.portal_intake.description', { reason }),
				to: [{ policy: 'operations' as const }],
				link: { model: 'booking_requests' as const, id: request.id },
				once: `intake-${request.id}`
			}))
		);
	}
});
