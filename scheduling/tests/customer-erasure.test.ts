/**
 * A customer's PDPA erasure: operations, who answer the request, erase one customer's personal data, with the portal
 * quote made under their number; a provider erases nothing.
 */
import { expect, layer } from '@effect/vitest';
import { TestWorkspace } from '@norbital-ai/fuselage-cli/test';
import { Effect, Schema } from 'effect';
import { fixtureId, present } from './test-runtime.js';

const CUSTOMER = fixtureId('customers', '019ad736-f330-7000-a470-f87a20a7b895');
const QUOTE = fixtureId('availability_requests', '019b76dc-0790-7000-a470-307912f48d15');
const PHONE = '+15550100101';

const Customers = Schema.Struct({
	customers: Schema.Struct({
		rows: Schema.Array(
			Schema.Struct({
				id: Schema.String,
				revision: Schema.Int,
				name: Schema.String,
				phone: Schema.String,
				email: Schema.NullOr(Schema.String),
				address: Schema.String,
				notes: Schema.NullOr(Schema.String)
			})
		)
	})
});
const Quotes = Schema.Struct({
	availability_requests: Schema.Struct({
		rows: Schema.Array(Schema.Struct({ phone: Schema.String, address: Schema.String }))
	})
});
const Erased = Schema.Struct({ notices: Schema.Int, requests: Schema.Int, quotes: Schema.Int });

layer(TestWorkspace.layer({ root: `${process.cwd()}/`, now: '2026-09-29T08:00:00.000Z' }), {
	excludeTestServices: true
})('customer erasure', (it) => {
	it.effect('operations erase a customer’s personal data; a provider cannot', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			const admin = yield* t.as(t.admin);
			const customer = Effect.gen(function* () {
				const page = yield* Schema.decodeUnknownEffect(Customers)(
					yield* admin.query({ customers: { where: { id: { eq: CUSTOMER } }, limit: 1 } })
				);
				return present(page.customers.rows[0]);
			});
			const before = yield* customer;
			const target = { id: CUSTOMER, revision: before.revision };

			// a provider holds no erase: the customer is not even there for them, and the erasure is no start of theirs
			const provider = yield* t.as(t.member(['provider']));
			expect(
				yield* Effect.flip(provider.act({ 'customers.erase': { target, set: { name: 'Erased' } } }))
			).toMatchObject({ _tag: 'ActRefused', code: 'not_found' });
			expect(
				yield* Effect.flip(provider.run('customers_erase', { customer: CUSTOMER }, Erased))
			).toMatchObject({ _tag: 'ActRefused', code: 'forbidden' });
			expect(yield* customer).toEqual(before);

			const ops = yield* t.as(t.member(['operations']));
			expect(yield* ops.run('customers_erase', { customer: CUSTOMER }, Erased)).toEqual({
				notices: 0,
				requests: 0,
				quotes: 1
			});
			const after = yield* customer;
			expect(after).toMatchObject({ name: 'Erased', email: null, address: 'Erased', notes: null });
			expect(after.phone).not.toBe(PHONE);
			// the quote made under their number now carries the same stand-in
			const quotes = yield* Schema.decodeUnknownEffect(Quotes)(
				yield* admin.query({ availability_requests: { where: { id: { eq: QUOTE } }, limit: 1 } })
			);
			expect(quotes.availability_requests.rows).toEqual([
				{ phone: after.phone, address: 'Erased' }
			]);
			// no earlier revision keeps what was erased
			const history = JSON.stringify(yield* admin.history('customers', CUSTOMER));
			for (const erased of [before.name, PHONE, 'customer-one@example.test', before.address])
				expect(history).not.toContain(erased);
		})
	);
});
