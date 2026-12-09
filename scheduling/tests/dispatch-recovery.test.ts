/**
 * Dispatch settles what the automations could not: replacements in bulk, a shift a provider confirmed
 * by phone, and portal requests no provider could take.
 */
import { expect, layer } from '@effect/vitest';
import { Instant, PlainDate, type Id } from '@norbital-ai/fuselage';
import { JobResult, TestWorkspace, runAutomation, type Kit } from '@norbital-ai/fuselage-cli/test';
import { Effect, Schema } from 'effect';
import { fixtureId, present } from './test-runtime.js';

const SERVICE = fixtureId('services', '019ad736-e778-7000-b1fe-861d5e541192');
const CUSTOMER = fixtureId('customers', '019ad736-f330-7000-a470-f87a20a7b895');
const ALPHA = fixtureId('providers', '019b76dc-1f00-7000-a3bb-dd6cc8f5ac58');
const CHARLIE = fixtureId('providers', '019b76dc-22e8-7000-a81d-cf841de9d389');
const ASKED = fixtureId('appointments', '019b76dc-0f60-7000-a62e-d53c2544c573');
const phone = '+15550100101';
const address = '100 Market Street, Suite 101';
const location = { lat: 40.7128, lng: -74.006 };

const Appointments = Schema.Struct({
	appointments: Schema.Struct({
		rows: Schema.Array(
			Schema.Struct({
				provider: Schema.NullOr(Schema.String),
				attention: Schema.String,
				shift_check: Schema.String
			})
		)
	})
});
const Requests = Schema.Struct({
	booking_requests: Schema.Struct({
		rows: Schema.Array(
			Schema.Struct({
				id: Schema.String,
				revision: Schema.Int,
				status: Schema.String,
				outcome: Schema.NullOr(Schema.String),
				booking: Schema.NullOr(Schema.String)
			})
		)
	})
});

const appointmentOf = Effect.fnUntraced(function* (t: Kit, id: Id<'appointments'>) {
	const admin = yield* t.as(t.admin);
	const page = yield* Schema.decodeUnknownEffect(Appointments)(
		yield* admin.query({ appointments: { where: { id: { eq: id } }, limit: 1 } })
	);
	return present(page.appointments.rows[0]);
});

const requestOf = Effect.fnUntraced(function* (t: Kit, id: Id<'booking_requests'>) {
	const admin = yield* t.as(t.admin);
	const page = yield* Schema.decodeUnknownEffect(Requests)(
		yield* admin.query({ booking_requests: { where: { id: { eq: id } }, limit: 1 } })
	);
	return present(page.booking_requests.rows[0]);
});

const bookUnassigned = Effect.fnUntraced(function* (t: Kit) {
	const ops = yield* t.as(t.member(['operations']));
	const booked = yield* ops.act({
		'bookings.create': [
			{
				customer: CUSTOMER,
				service: SERVICE,
				address,
				location,
				preference: 'any',
				repeat: 'once',
				appointments: [
					{
						slot: {
							start: Instant.make('2026-09-30T10:00:00.000Z'),
							end: Instant.make('2026-09-30T11:00:00.000Z')
						},
						address,
						location,
						skill: 'hvac_service',
						attention: 'unassigned'
					}
				]
			}
		]
	});
	return fixtureId(
		'appointments',
		present(booked.records.find((r) => r.model === 'appointments')).id
	);
});

layer(TestWorkspace.layer({ root: `${process.cwd()}/`, now: '2026-09-29T08:00:00.000Z' }), {
	excludeTestServices: true
})('dispatch recovery', (it) => {
	it.effect('confirms an asked shift for the provider, and only operations may', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			const provider = yield* t.as(t.member(['provider']));
			expect(
				yield* Effect.flip(
					provider.run('appointments_mark_shift_confirmed', { targets: [ASKED] }, Schema.Unknown)
				)
			).toMatchObject({ _tag: 'ActRefused' });

			const ops = yield* t.as(t.member(['operations']));
			yield* ops.run('appointments_mark_shift_confirmed', { targets: [ASKED] }, Schema.Unknown);
			expect(yield* appointmentOf(t, ASKED)).toMatchObject({
				provider: ALPHA,
				shift_check: 'confirmed'
			});
		})
	);

	it.effect('approves replacements for several appointments at once, one provider each', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			const ops = yield* t.as(t.member(['operations']));
			const targets = [yield* bookUnassigned(t), yield* bookUnassigned(t)];
			for (const automation of [
				'appointments_recommend',
				'appointments_accept_proposal'
			] as const) {
				yield* ops.run(automation, { targets }, Schema.Unknown);
			}
			const settled = yield* Effect.forEach(targets, (id) => appointmentOf(t, id));
			expect(settled.map((a) => a.provider).sort()).toEqual([ALPHA, CHARLIE].sort());
			expect(settled.map((a) => a.attention)).toEqual(['none', 'none']);
		})
	);

	it.effect('settles follow-up portal requests: at their time, at another time, or unbooked', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			const ops = yield* t.as(t.member(['operations']));
			const customer = yield* t.as(
				t.member(['customer'], {
					external: true,
					phone,
					party: { model: 'customers', id: CUSTOMER }
				})
			);

			// a live quote for a day, then both providers take leave before three requests for it arrive
			const quote = yield* customer.run(
				'portal_quote',
				{ address, location, service: SERVICE, repeat: 'once' },
				Schema.Struct({ quote: Schema.String, starts: Schema.Array(Schema.String) })
			);
			const availability = fixtureId('availability_requests', quote.quote);
			const starts = quote.starts.filter((s) => s.startsWith('2026-10-05'));
			const start = Instant.unsafe(present(starts[0]));
			const another = Instant.unsafe(present(starts.at(-1)));
			const day = PlainDate.unsafe(start.slice(0, 10));
			const leave = yield* ops.act({
				'provider_time_off.create': [ALPHA, CHARLIE].map((provider) => ({
					provider,
					period: { from: day, to: day },
					reason: 'leave' as const
				}))
			});
			const requested = yield* customer.act({
				'booking_requests.create': Array.from({ length: 3 }, () => ({
					name: 'Fixture Customer One',
					phone,
					address,
					service: SERVICE,
					repeat: 'once' as const,
					start,
					availability
				}))
			});
			yield* t.run_due();
			const ids = requested.records
				.filter((r) => r.model === 'booking_requests')
				.map((r) => fixtureId('booking_requests', r.id));
			for (const id of ids) expect((yield* requestOf(t, id)).status).toBe('follow_up');

			// nobody is free: a retry books nothing and says why on each request
			const none = yield* runAutomation(
				t,
				ops.run('booking_requests_convert', { targets: ids }, JobResult)
			);
			expect(none).toMatchObject({ state: 'succeeded', output: { booked: 0, waiting: 3 } });

			// one provider is back: one request gets the time, the others stay in follow-up with the reason
			const back = present(leave.records.find((r) => r.model === 'provider_time_off'));
			yield* ops.act({
				'provider_time_off.delete': [
					{ target: { id: fixtureId('provider_time_off', back.id), revision: 1 } }
				]
			});
			const some = yield* runAutomation(
				t,
				ops.run('booking_requests_convert', { targets: ids }, JobResult)
			);
			expect(some).toMatchObject({ state: 'succeeded', output: { booked: 1, waiting: 2 } });
			const [first, second, third] = ids.map((id) => present(id));
			expect(yield* requestOf(t, present(first))).toMatchObject({
				status: 'booked',
				outcome: null,
				booking: expect.any(String)
			});
			expect(yield* requestOf(t, present(second))).toMatchObject({
				status: 'follow_up',
				outcome: 'No qualified provider is free at the requested time.',
				booking: null
			});

			// booking another time for the second settles it with its booking
			const alternate = {
				customer: CUSTOMER,
				service: SERVICE,
				preference: 'any' as const,
				repeat: 'once' as const,
				start: another,
				request: present(second)
			};
			const { booking } = yield* ops.run(
				'bookings_book',
				alternate,
				Schema.Struct({ booking: Schema.String })
			);
			expect(yield* requestOf(t, present(second))).toMatchObject({
				status: 'booked',
				outcome: null,
				booking
			});
			// a settled request is never booked twice
			expect(yield* Effect.flip(ops.run('bookings_book', alternate, Schema.Unknown))).toMatchObject(
				{ _tag: 'ActRefused', key: 'errors.request_not_follow_up' }
			);

			// the third is dismissed unbooked
			const { revision } = yield* requestOf(t, present(third));
			yield* ops.act({
				'booking_requests.update': [
					{ target: { id: present(third), revision }, set: { status: 'closed' } }
				]
			});
			expect((yield* requestOf(t, present(third))).status).toBe('closed');
		})
	);
});
