import { Effect } from 'effect';
import { automation } from '@norbital-ai/fuselage';
import { targetOf } from '../lib/dispatch.js';

/** What an erased text field reads. */
const ERASED = 'Erased';

/**
 * Erases one customer's personal data on their request (PDPA): their record, their notices, and the portal quotes and
 * requests made under their number, in one transaction. Each record stays, with its personal fields overwritten and their
 * earlier values purged from its history, so bookings and appointments keep their customer. The number becomes one no
 * person holds, unique as the customer's own id, so a returning customer is recognised as new.
 */
export default automation({
	mode: 'call',
	description: 'automations.customers_erase.description',
	input: { customer: { kind: 'ref', to: 'customers' } },
	output: {
		kind: 'object',
		fields: { notices: { kind: 'int' }, requests: { kind: 'int' }, quotes: { kind: 'int' } }
	},
	policies: ['operations'],
	run: function* ({ customer }, ctx) {
		const [person] = (yield* ctx.query.customers({
			name: 'default',
			where: { id: { eq: customer } },
			limit: 1
		})).rows;
		if (person === undefined) return yield* ctx.refuse('errors.customer_missing');
		const { customer_notices, booking_requests, availability_requests } = yield* Effect.all(
			{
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
		// every record of theirs goes in this one transaction; none may be left behind
		if (
			customer_notices.next !== null ||
			booking_requests.next !== null ||
			availability_requests.next !== null
		)
			return yield* ctx.refuse('errors.customer_erase_too_large');
		const notices = customer_notices.rows.map(targetOf);
		const requests = booking_requests.rows.map(targetOf);
		const quotes = availability_requests.rows.map(targetOf);
		const phone = `+0${BigInt(`0x${customer.replaceAll('-', '')}`)}`;
		yield* ctx.transaction([
			ctx.erase.customers({
				target: targetOf(person),
				set: { name: ERASED, phone, email: null, address: ERASED, location: null, notes: null }
			}),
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
		return { notices: notices.length, requests: requests.length, quotes: quotes.length };
	}
});
