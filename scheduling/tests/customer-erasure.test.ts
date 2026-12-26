import { expect, layer } from '@effect/vitest';
import { committed, TestWorkspace } from '@norbital-ai/fuselage-cli/test';
import { Effect, Schema } from 'effect';
import { fixtureId, present } from './test-runtime.js';

const CUSTOMER = fixtureId('customers', '019ad736-f330-7000-a470-f87a20a7b895');
const BOOKING = fixtureId('bookings', '019b76dc-0f60-7000-a62e-d53c2544c573');
const APPOINTMENT = fixtureId('appointments', '019b76dc-0f60-7000-a62e-d53c2544c573');
const COMPLETED_APPT = fixtureId('appointments', '019b76dc-1348-7000-8bfd-cd9a22600c91');
const QUOTE = fixtureId('availability_requests', '019b76dc-0790-7000-a470-307912f48d15');
const PHONE = '+15550100101';

const Customers = Schema.Struct({
	rows: Schema.Array(
		Schema.Struct({
			id: Schema.String,
			revision: Schema.Int,
			name: Schema.String,
			phone: Schema.String,
			email: Schema.NullOr(Schema.String),
			address: Schema.String,
			location: Schema.NullOr(Schema.Struct({ lat: Schema.Number, lng: Schema.Number })),
			notes: Schema.NullOr(Schema.String)
		})
	)
});
const Bookings = Schema.Struct({
	rows: Schema.Array(
		Schema.Struct({
			id: Schema.String,
			address: Schema.String,
			location: Schema.NullOr(Schema.Struct({ lat: Schema.Number, lng: Schema.Number })),
			notes: Schema.NullOr(Schema.String)
		})
	)
});
const Appointments = Schema.Struct({
	rows: Schema.Array(
		Schema.Struct({
			id: Schema.String,
			revision: Schema.Int,
			address: Schema.String,
			location: Schema.NullOr(Schema.Struct({ lat: Schema.Number, lng: Schema.Number })),
			completion_notes: Schema.NullOr(Schema.String)
		})
	)
});
const Quotes = Schema.Struct({
	rows: Schema.Array(Schema.Struct({ phone: Schema.String, address: Schema.String }))
});
const Erased = Schema.Struct({
	bookings: Schema.Int,
	appointments: Schema.Int,
	notices: Schema.Int,
	requests: Schema.Int,
	quotes: Schema.Int
});

layer(TestWorkspace.layer({ root: `${process.cwd()}/`, now: '2026-09-29T08:00:00.000Z' }), {
	excludeTestServices: true
})('customer erasure', (it) => {
	it.effect(
		'operations erase personal data across profile, bookings, appointments, and quotes; a provider cannot',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				const admin = yield* t.as(t.admin);
				const readCustomer = Effect.gen(function* () {
					const page = yield* Schema.decodeUnknownEffect(Customers)(
						yield* admin.query.customers({
							name: 'default',
							where: { id: { eq: CUSTOMER } },
							limit: 1
						})
					);
					return present(page.rows[0]);
				});
				const readAppt = (id: typeof APPOINTMENT) =>
					Effect.gen(function* () {
						const page = yield* Schema.decodeUnknownEffect(Appointments)(
							yield* admin.query.appointments({ name: 'row', where: { id: { eq: id } }, limit: 1 })
						);
						return present(page.rows[0]);
					});

				const before = yield* readCustomer;
				const target = { id: CUSTOMER, revision: before.revision };

				const provider = yield* t.as(t.member(['provider']));
				expect(
					yield* Effect.flip(provider.erase.customers({ target, set: { name: 'Erased' } }))
				).toMatchObject({ _tag: 'ActRefused', code: 'not_found' });
				expect(
					yield* Effect.flip(provider.run('customers_erase', { customer: CUSTOMER }, Erased))
				).toMatchObject({ _tag: 'ActRefused', code: 'forbidden' });
				expect(yield* readCustomer).toEqual(before);

				const comp1 = yield* readAppt(COMPLETED_APPT);
				committed(
					yield* admin.update.appointments([
						{
							target: { id: COMPLETED_APPT, revision: comp1.revision },
							set: { status: 'in_progress' }
						}
					])
				);
				const comp2 = yield* readAppt(COMPLETED_APPT);
				committed(
					yield* admin.update.appointments([
						{
							target: { id: COMPLETED_APPT, revision: comp2.revision },
							set: { status: 'completed', completion_notes: 'Side gate code 4829' }
						}
					])
				);

				const ops = yield* t.as(t.member(['operations']));
				expect(yield* ops.run('customers_erase', { customer: CUSTOMER }, Erased)).toEqual({
					bookings: 2,
					appointments: 2,
					notices: 0,
					requests: 0,
					quotes: 1
				});
				const after = yield* readCustomer;
				expect(after).toMatchObject({
					name: 'Erased',
					email: null,
					address: 'Erased',
					location: null,
					notes: null
				});
				expect(after.phone).not.toBe(PHONE);

				const bookings = yield* Schema.decodeUnknownEffect(Bookings)(
					yield* admin.query.bookings({
						name: 'row',
						where: { customer: { eq: CUSTOMER } },
						limit: 10
					})
				);
				expect(bookings.rows).toHaveLength(2);
				for (const b of bookings.rows) {
					expect(b).toMatchObject({ address: 'Erased', location: null, notes: null });
				}

				for (const id of [APPOINTMENT, COMPLETED_APPT]) {
					expect(yield* readAppt(id)).toMatchObject({
						address: 'Erased',
						location: null,
						completion_notes: null
					});
				}

				const quotes = yield* Schema.decodeUnknownEffect(Quotes)(
					yield* admin.query.availability_requests({
						name: 'row',
						where: { id: { eq: QUOTE } },
						limit: 1
					})
				);
				expect(quotes.rows).toEqual([{ phone: after.phone, address: 'Erased' }]);

				const customerHistory = JSON.stringify(yield* admin.history('customers', CUSTOMER));
				const bookingHistory = JSON.stringify(yield* admin.history('bookings', BOOKING));
				const apptHistory = JSON.stringify(yield* admin.history('appointments', APPOINTMENT));
				const completedHistory = JSON.stringify(
					yield* admin.history('appointments', COMPLETED_APPT)
				);
				for (const erased of [before.name, PHONE, 'customer-one@example.test', before.address])
					expect(customerHistory).not.toContain(erased);
				expect(bookingHistory).not.toContain(before.address);
				expect(apptHistory).not.toContain(before.address);
				expect(completedHistory).not.toContain(before.address);
				expect(completedHistory).not.toContain('Side gate code 4829');
			})
	);
});
