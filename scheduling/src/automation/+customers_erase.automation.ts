import { Effect } from 'effect';
import { automation } from '@norbital-ai/fuselage';
import { targetOf } from '../service/dispatch/+service.ts';

const ERASED = 'Erased';

/**
 * Erases one customer's personal data on their request (PDPA): their record, bookings, appointments and notices, and the
 * portal quotes and requests made under their number, in one transaction. Each record stays, with its personal fields
 * overwritten and their earlier values purged from its history, so bookings and appointments keep their customer. The
 * number becomes one no person holds, unique as the customer's own id, so a returning customer is recognised as new.
 */
export default automation({
	mode: 'call',
	description: 'automations.customers_erase.description',
	input: { customer: { kind: 'ref', to: 'customers' } },
	output: {
		kind: 'object',
		fields: {
			bookings: { kind: 'int' },
			appointments: { kind: 'int' },
			notices: { kind: 'int' },
			requests: { kind: 'int' },
			quotes: { kind: 'int' }
		}
	},
	policies: ['operations_automation'],
	starters: ['operations'],
	run: function* ({ customer }, ctx) {
		const [person] = (yield* ctx.query.customers({
			name: 'default',
			where: { id: { eq: customer } },
			limit: 1
		})).rows;
		if (person === undefined) return yield* ctx.refuse('errors.customer_missing');
		const { bookings, appointments, customer_notices, booking_requests, availability_requests } =
			yield* Effect.all(
				{
					bookings: ctx.query.bookings({
						name: 'row',
						where: { customer: { eq: customer } },
						limit: 5000,
						omit: ['address', 'location', 'notes']
					}),
					appointments: ctx.query.appointments({
						name: 'dispatch',
						where: { booking: { is: { customer: { eq: customer } } } },
						limit: 5000,
						omit: ['booking', 'location']
					}),
					customer_notices: ctx.query.customer_notices({
						name: 'row',
						where: { customer: { eq: customer } },
						limit: 5000,
						omit: ['subject', 'body', 'reply_excerpt']
					}),
					booking_requests: ctx.query.booking_requests({
						name: 'row',
						where: { phone: { eq: person.phone } },
						limit: 5000,
						omit: ['address', 'notes', 'outcome']
					}),
					availability_requests: ctx.query.availability_requests({
						name: 'row',
						where: { phone: { eq: person.phone } },
						limit: 5000,
						omit: ['address', 'starts']
					})
				},
				{ concurrency: 'unbounded' }
			);
		if (
			bookings.next !== null ||
			appointments.next !== null ||
			customer_notices.next !== null ||
			booking_requests.next !== null ||
			availability_requests.next !== null
		)
			return yield* ctx.refuse('errors.customer_erase_too_large');
		const bookingTargets = bookings.rows.map(targetOf);
		const appointmentTargets = appointments.rows.map(targetOf);
		const notices = customer_notices.rows.map(targetOf);
		const requests = booking_requests.rows.map(targetOf);
		const quotes = availability_requests.rows.map(targetOf);
		const phone = `+0${BigInt(`0x${customer.replaceAll('-', '')}`)}`;
		yield* ctx.transaction([
			ctx.erase.customers({
				target: targetOf(person),
				set: { name: ERASED, phone, email: null, address: ERASED, location: null, notes: null }
			}),
			...(bookingTargets.length === 0
				? []
				: [
						ctx.erase.bookings({
							target: bookingTargets,
							set: { address: ERASED, location: null, notes: null }
						})
					]),
			...(appointmentTargets.length === 0
				? []
				: [
						ctx.erase.appointments({
							target: appointmentTargets,
							set: { address: ERASED, location: null, completion_notes: null }
						})
					]),
			...(notices.length === 0
				? []
				: [
						ctx.erase.customer_notices({
							target: notices,
							set: { body: ERASED, to_address: null, reply_excerpt: null }
						})
					]),
			...(requests.length === 0
				? []
				: [
						ctx.erase.booking_requests({
							target: requests,
							set: { name: ERASED, phone, email: null, address: ERASED, notes: null }
						})
					]),
			...(quotes.length === 0
				? []
				: [
						ctx.erase.availability_requests({
							target: quotes,
							set: { phone, address: ERASED, location: null }
						})
					])
		]);
		return {
			bookings: bookingTargets.length,
			appointments: appointmentTargets.length,
			notices: notices.length,
			requests: requests.length,
			quotes: quotes.length
		};
	}
});
