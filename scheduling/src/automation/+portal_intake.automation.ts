import { Effect, Result } from 'effect';
import { automation, new_id } from '@norbital-ai/fuselage';
import { bookService } from '../lib/booking.js';
import { targetOf } from '../lib/dispatch.js';
import { formatInstant } from '../lib/format.js';

/**
 * Books verified customer portal requests automatically when a qualified provider is free;
 * otherwise moves the request to `follow_up` and notifies operations and the customer.
 */
export default automation({
	description:
		'Books each portal request automatically when a provider is free, or routes it to operations for follow-up.',
	input: { ids: { kind: 'ref', to: 'booking_requests', many: true, min_items: 1 } },
	policies: ['dispatch_automation'],
	run: function* ({ ids }, ctx) {
		const { rows } = (yield* ctx.query({
			booking_requests: {
				where: { id: { in: ids }, status: { eq: 'received' } },
				limit: ids.length + 1
			}
		})).booking_requests;
		const phones = [...new Set(rows.map((r) => r.phone))];
		const availIds = [
			...new Set(rows.flatMap((r) => (r.availability === null ? [] : [r.availability])))
		];
		const preloadedCustomers =
			phones.length === 0
				? []
				: (yield* ctx.query({
						customers: { where: { phone: { in: phones } }, limit: Math.max(phones.length * 2, 100) }
					})).customers.rows;
		const preloadedAvail =
			availIds.length === 0
				? []
				: (yield* ctx.query({
						availability_requests: { where: { id: { in: availIds } }, limit: availIds.length }
					})).availability_requests.rows;
		const customerByPhone = new Map<
			string,
			{
				readonly id: (typeof preloadedCustomers)[number]['id'];
				readonly address: string;
				readonly location: (typeof preloadedCustomers)[number]['location'];
			}
		>(preloadedCustomers.map((c) => [c.phone, c]));
		const availById = new Map(preloadedAvail.map((a) => [a.id, a]));
		for (const r of rows) {
			const known = customerByPhone.get(r.phone);
			let customer = known?.id;
			let profile = known ?? null;
			if (customer === undefined) {
				const hits = yield* ctx.geo
					.search(r.address)
					.pipe(Effect.catch((failure) => Effect.logWarning(failure).pipe(Effect.as([]))));
				const point = hits[0]?.point;
				const { records } = yield* ctx.act(
					{
						'customers.create': [
							{
								name: r.name,
								address: r.address,
								phone: r.phone,
								...(r.email === null ? {} : { email: r.email }),
								...(point === undefined ? {} : { location: point })
							}
						]
					},
					{ key: `intake-customer:${r.id}` }
				);
				const created = records.find((record) => record.model === 'customers');
				if (created === undefined) return yield* ctx.refuse('errors.customer_not_created');
				customer = created.id;
				profile = { id: customer, address: r.address, location: point ?? null };
				customerByPhone.set(r.phone, profile);
			}
			const availability = r.availability === null ? null : (availById.get(r.availability) ?? null);
			const destination =
				availability?.location ?? (profile?.address === r.address ? profile.location : null);
			const preferred =
				availability?.preference === 'preferred' && availability.provider !== null
					? [availability.provider]
					: [];
			const booking = new_id('bookings');
			const booked = yield* Effect.result(
				bookService(
					{
						customer,
						service: r.service,
						preference: preferred.length > 0 ? 'preferred' : 'any',
						...(preferred.length === 0 ? {} : { providers: preferred }),
						address: r.address,
						...(destination == null ? {} : { location: destination }),
						start: r.start,
						repeat: r.repeat,
						...(r.notes === null ? {} : { notes: r.notes })
					},
					ctx,
					{
						id: booking,
						request: [{ target: targetOf(r), set: { status: 'booked', booking } }]
					}
				)
			);
			if (Result.isSuccess(booked)) continue;
			const why = booked.failure.message;
			const when = formatInstant(r.start, ctx.tz);
			yield* ctx.act(
				{
					'booking_requests.update': [
						{ target: targetOf(r), set: { status: 'follow_up', outcome: why } }
					],
					'customer_notices.create': [
						{
							customer,
							subject: `We received your booking request ${r.number}`,
							body: `Thank you, ${r.name}. No provider is available at ${when}, so our scheduling team will reach out shortly with the nearest open times.`
						}
					]
				},
				{ key: `intake-followup:${r.id}:${r.revision}` }
			);
			yield* ctx.notify({
				title: `Portal request ${r.number} needs follow-up`,
				description: why,
				to: [{ policy: 'operations' }],
				link: { model: 'booking_requests', id: r.id },
				once: `intake-${r.id}`
			});
		}
	}
});
