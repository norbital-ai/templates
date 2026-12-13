/**
 * End-to-end scheduling, dispatch recovery, native state stamping, Google Routes caching,
 * recurring booking atomicity, portal intake, and RBAC isolation tests through the real Fuselage engine.
 */
import { expect, layer } from '@effect/vitest';
import { Instant, PlainDate, type ActInput, type Id } from '@norbital-ai/fuselage';
import { JobResult, TestWorkspace, runAutomation, type Kit } from '@norbital-ai/fuselage-cli/test';
import { Effect, Schema } from 'effect';
import { fixtureId, present } from './test-runtime.js';

const SERVICE = fixtureId('services', '019ad736-e778-7000-b1fe-861d5e541192');
const CUSTOMER = fixtureId('customers', '019ad736-f330-7000-a470-f87a20a7b895');
const CUSTOMER_TWO = fixtureId('customers', '019ad736-f330-7000-a470-f87a20a7b896');
const ALPHA = fixtureId('providers', '019b76dc-1f00-7000-a3bb-dd6cc8f5ac58');
const CHARLIE = fixtureId('providers', '019b76dc-22e8-7000-a81d-cf841de9d389');
/** Alpha's 10:00 UTC appointment: shift check asked at 07:45, reply window elapsed at 08:00. */
const CHECKED = fixtureId('appointments', '019b76dc-0f60-7000-a62e-d53c2544c573');
/** Charlie's 08:45 UTC appointment: confirmed, far GPS fix triggers ETA risk. */
const DRIVEN = fixtureId('appointments', '019b76dc-1348-7000-8bfd-cd9a22600c91');
/** Ready availability quote for Wednesday 10:00 UTC. */
const QUOTE = fixtureId('availability_requests', '019b76dc-0790-7000-a470-307912f48d15');
const WEDNESDAY_10 = Instant.make('2026-09-30T10:00:00.000Z');
const phone = '+15550100101';
const phoneTwo = '+15550100102';
const address = '100 Market Street, Suite 101';

const desk = (t: Kit) => t.as(t.member(['operations']));
function committed(outcome: { readonly kind: string }) {
	if (outcome.kind !== 'committed') throw new Error(JSON.stringify(outcome));
}

const AppointmentPage = Schema.Struct({
	appointments: Schema.Struct({
		rows: Schema.Array(
			Schema.Struct({
				id: Schema.String,
				revision: Schema.Int,
				status: Schema.String,
				attention: Schema.String,
				eta_minutes: Schema.NullOr(Schema.Number),
				shift_check: Schema.String,
				provider: Schema.NullOr(Schema.String),
				proposed_provider: Schema.NullOr(Schema.String),
				started_at: Schema.NullOr(Schema.String),
				completed_at: Schema.NullOr(Schema.String),
				late_cancellation: Schema.Boolean
			})
		)
	})
});

const appointmentRow = Effect.fnUntraced(function* (t: Kit, target: Id<'appointments'>) {
	const admin = yield* t.as(t.admin);
	const page = yield* Schema.decodeUnknownEffect(AppointmentPage)(
		yield* admin.query({ appointments: { where: { id: { eq: target } }, limit: 1 } })
	);
	return present(page.appointments.rows[0]);
});

const Rows = Schema.Struct({ rows: Schema.Array(Schema.Record(Schema.String, Schema.Unknown)) });

layer(
	TestWorkspace.layer({
		root: `${process.cwd()}/`,
		now: '2026-09-29T08:00:00.000Z'
	}),
	{ excludeTestServices: true }
)('competing desk bookings', (it) => {
	it.effect('only one competing booking takes the same provider and slot', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			const ops = yield* desk(t);
			const request = () =>
				ops.run(
					'bookings_book',
					{
						customer: CUSTOMER,
						service: SERVICE,
						preference: 'preferred',
						providers: [ALPHA],
						start: Instant.make('2026-10-01T10:00:00.000Z'),
						repeat: 'once',
						appointments: 1
					},
					Schema.Struct({ booking: Schema.String, assigned: Schema.Int })
				);
			const outcomes = yield* Effect.forEach([1, 2], () => Effect.result(request()), {
				concurrency: 2
			});
			const won = outcomes.flatMap((result) => (result._tag === 'Success' ? [result.success] : []));
			expect(won).toHaveLength(1);
			expect(won[0]?.assigned).toBe(1);
			const [booking] = won;
			if (!booking) throw new Error('No booking won');
			yield* ops.run(
				'bookings_cancel',
				{ targets: [fixtureId('bookings', booking.booking)] },
				Schema.Unknown
			);
			expect((yield* request()).assigned).toBe(1);
		})
	);
});

layer(
	TestWorkspace.layer({
		root: `${process.cwd()}/`,
		now: '2026-09-29T08:00:00.000Z'
	}),
	{ excludeTestServices: true }
)('scheduling workflow', (it) => {
	it.effect('flags eta_risk when provider live travel exceeds the configured ETA limit', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			const admin = yield* t.as(t.admin);
			const run = yield* runAutomation(
				t,
				admin.run('eta_check', { appointment: DRIVEN }, JobResult)
			);
			expect(run.state).toBe('succeeded');
			const late = yield* appointmentRow(t, DRIVEN);
			expect(late.attention).toBe('eta_risk');
			expect(late.eta_minutes).toBeGreaterThan(30);
		})
	);

	it.effect('logs time off and proposes a replacement after shift-check silence', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			const admin = yield* t.as(t.admin);
			expect((yield* runAutomation(t, admin.run('shift_watch', {}, JobResult))).state).toBe(
				'succeeded'
			);
			expect(yield* appointmentRow(t, CHECKED)).toMatchObject({
				shift_check: 'no_response',
				provider: null,
				proposed_provider: CHARLIE,
				attention: 'awaiting_approval'
			});
			const timeOff = yield* Schema.decodeUnknownEffect(Schema.Struct({ provider_time_off: Rows }))(
				yield* admin.query({ provider_time_off: { where: { provider: { eq: ALPHA } } } })
			);
			expect(timeOff.provider_time_off.rows).toMatchObject([{ reason: 'unavailable' }]);

			yield* (yield* desk(t)).run(
				'appointments_accept_proposal',
				{ targets: [CHECKED] },
				Schema.Unknown
			);
			// the new provider is asked to confirm in turn
			yield* t.run_due();
			expect(yield* appointmentRow(t, CHECKED)).toMatchObject({
				provider: CHARLIE,
				proposed_provider: null,
				attention: 'none'
			});
		})
	);

	it.effect(
		'enforces provider ownership on shift answers, GPS updates, and native status stamps',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				const admin = yield* t.as(t.admin);
				const linkProvider = (row: Id<'providers'>) =>
					Effect.gen(function* () {
						const member = t.member(['provider']);
						const user = fixtureId('sys_user', member.id);
						const { providers } = yield* Schema.decodeUnknownEffect(
							Schema.Struct({
								providers: Schema.Struct({
									rows: Schema.Array(Schema.Struct({ revision: Schema.Int }))
								})
							})
						)(
							yield* admin.query({
								providers: { where: { id: { eq: row } }, fields: ['revision'] }
							})
						);
						const revision = present(providers.rows[0]).revision;
						committed(
							yield* admin.act({
								'providers.update': [{ target: { id: row, revision }, set: { user } }]
							})
						);
						return yield* t.as(member);
					});

				const alpha = yield* linkProvider(ALPHA);
				const charlie = yield* linkProvider(CHARLIE);
				const beforeDenied = yield* appointmentRow(t, CHECKED);
				expect(beforeDenied).toMatchObject({ provider: CHARLIE, shift_check: 'asked' });

				// Denied: Alpha cannot confirm Charlie's appointment
				expect(
					yield* Effect.flip(
						alpha.run('appointments_confirm_shift', { targets: [DRIVEN] }, Schema.Unknown)
					)
				).toMatchObject({ _tag: 'ActRefused' });
				expect(yield* appointmentRow(t, CHECKED)).toEqual(beforeDenied);

				// Denied: Alpha cannot overwrite Charlie's GPS position
				const charlieRev = present(
					(yield* Schema.decodeUnknownEffect(
						Schema.Struct({
							providers: Schema.Struct({
								rows: Schema.Array(Schema.Struct({ revision: Schema.Int }))
							})
						})
					)(
						yield* admin.query({
							providers: { where: { id: { eq: CHARLIE } }, fields: ['revision'] }
						})
					)).providers.rows[0]
				).revision;
				expect(
					yield* Effect.flip(
						alpha.act({
							'providers.update': [
								{
									target: { id: CHARLIE, revision: charlieRev },
									set: { last_location: { lat: 40.75, lng: -73.99 } }
								}
							]
						})
					)
				).toMatchObject({ _tag: 'ActRefused' });

				// Admitted: Charlie confirms their day and completes their own appointment with native stamps
				yield* charlie.run('appointments_confirm_shift', { targets: [DRIVEN] }, Schema.Unknown);
				expect(yield* appointmentRow(t, CHECKED)).toMatchObject({ shift_check: 'confirmed' });

				const drivenBefore = yield* appointmentRow(t, DRIVEN);
				committed(
					yield* charlie.act({
						'appointments.update': [
							{
								target: { id: DRIVEN, revision: drivenBefore.revision },
								set: { status: 'in_progress' }
							}
						]
					})
				);
				const inProgress = yield* appointmentRow(t, DRIVEN);
				expect(inProgress.status).toBe('in_progress');
				expect(inProgress.started_at).not.toBeNull();

				committed(
					yield* charlie.act({
						'appointments.update': [
							{
								target: { id: DRIVEN, revision: inProgress.revision },
								set: { status: 'completed', completion_notes: 'System inspected and tuned.' }
							}
						]
					})
				);
				const done = yield* appointmentRow(t, DRIVEN);
				expect(done.status).toBe('completed');
				expect(done.completed_at).not.toBeNull();
			})
	);

	it.effect(
		'enforces appointment eligibility on direct bookings.create, atomic recurring bookings_book, and bookings_cancel',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				const ops = yield* desk(t);
				const admin = yield* t.as(t.admin);

				// Direct bookings.create with an ineligible skill for Alpha is refused by appointments.create.transform
				expect(
					yield* Effect.flip(
						ops.act({
							'bookings.create': [
								{
									customer: CUSTOMER,
									service: SERVICE,
									address,
									location: { lat: 40.7128, lng: -74.006 },
									preference: 'any',
									repeat: 'once',
									appointments: [
										{
											slot: {
												start: Instant.make('2026-10-01T10:00:00.000Z'),
												end: Instant.make('2026-10-01T13:00:00.000Z')
											},
											address,
											location: { lat: 40.7128, lng: -74.006 },
											skill: 'unheld_specialty',
											provider: ALPHA,
											attention: 'none'
										}
									]
								}
							]
						})
					)
				).toMatchObject({ _tag: 'ActRefused', key: 'errors.provider.skill' });

				// Block Alpha on 2026-10-08 so a 2-week preferred recurring booking cannot cover week 2
				committed(
					yield* ops.act({
						'provider_time_off.create': [
							{
								provider: ALPHA,
								period: { from: PlainDate.make('2026-10-08'), to: PlainDate.make('2026-10-08') },
								reason: 'leave'
							}
						]
					})
				);
				const countBookings = Effect.fnUntraced(function* () {
					const page = yield* Schema.decodeUnknownEffect(Schema.Struct({ bookings: Rows }))(
						yield* admin.query({ bookings: { limit: 100 } })
					);
					return page.bookings.rows.length;
				});
				const beforeCount = yield* countBookings();
				const refused = yield* Effect.flip(
					ops.run(
						'bookings_book',
						{
							customer: CUSTOMER,
							service: SERVICE,
							preference: 'preferred',
							providers: [ALPHA],
							start: Instant.make('2026-10-01T10:00:00.000Z'),
							repeat: 'weekly',
							appointments: 2
						},
						Schema.Unknown
					)
				);
				expect(refused).toMatchObject({
					_tag: 'ActRefused',
					key: 'errors.no_provider_for_occurrence',
					values: { occurrence: 2 }
				});
				expect(yield* countBookings()).toBe(beforeCount);

				// Book 2-week recurring with `any` (week 1 -> Alpha/Charlie, week 2 -> Charlie)
				const out = yield* ops.run(
					'bookings_book',
					{
						customer: CUSTOMER,
						service: SERVICE,
						preference: 'any',
						start: Instant.make('2026-10-01T10:00:00.000Z'),
						repeat: 'weekly',
						appointments: 2
					},
					Schema.Struct({ booking: Schema.String, assigned: Schema.Int, unassigned: Schema.Int })
				);
				expect(out.assigned).toBe(2);
				expect(out.unassigned).toBe(0);
				const bookingId = fixtureId('bookings', out.booking);

				// Cancel the booking and verify both appointments move to cancelled
				yield* ops.run('bookings_cancel', { targets: [bookingId] }, Schema.Unknown);
				const appts = yield* Schema.decodeUnknownEffect(AppointmentPage)(
					yield* admin.query({ appointments: { where: { booking: { eq: bookingId } }, limit: 10 } })
				);
				expect(appts.appointments.rows).toHaveLength(2);
				expect(appts.appointments.rows.every((r) => r.status === 'cancelled')).toBe(true);
			})
	);

	it.effect(
		'enforces free_change_hours on routine appointments_rebook while permitting recovery rebooking',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				const ops = yield* desk(t);
				const admin = yield* t.as(t.admin);

				// CHECKED starts at 2026-09-29T10:00Z (2h from now < 24h free_change_hours) with attention = none
				const blocked = yield* Effect.flip(
					ops.run(
						'appointments_rebook',
						{ targets: [CHECKED], start: Instant.make('2026-10-02T10:00:00.000Z') },
						Schema.Unknown
					)
				);
				expect(blocked).toMatchObject({
					_tag: 'ActRefused',
					key: 'errors.customer_change_window',
					values: { hours: 24 }
				});

				// Put CHECKED into recovery (attention = unassigned) -> rebook now succeeds
				const cur = yield* appointmentRow(t, CHECKED);
				committed(
					yield* admin.act({
						'appointments.update': [
							{
								target: { id: CHECKED, revision: cur.revision },
								set: { attention: 'unassigned', provider: null }
							}
						]
					})
				);
				yield* ops.run(
					'appointments_rebook',
					{
						targets: [CHECKED],
						start: Instant.make('2026-10-02T10:00:00.000Z'),
						provider: CHARLIE
					},
					Schema.Unknown
				);
				expect(yield* appointmentRow(t, CHECKED)).toMatchObject({
					provider: CHARLIE,
					attention: 'none'
				});
			})
	);

	it.effect(
		'caches Google Routes legs in check_drives and reassigns unreachable appointments',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				const ops = yield* desk(t);
				const admin = yield* t.as(t.admin);

				// Create active Google Routes integration instance and stub matrix to return 90 min (5400s)
				const routesRes = yield* admin.act({
					'sys_integration.create': [
						{ integration: 'google_routes', name: 'Google Routes', owner: null }
					]
				});
				committed(routesRes);
				const routesId = present(routesRes.records.find((r) => r.model === 'sys_integration')).id;
				t.fakes.links.answer = (instance) =>
					Effect.succeed(
						instance === routesId
							? {
									status: 200,
									body: [
										{
											originIndex: 0,
											destinationIndex: 0,
											duration: '5400s',
											condition: 'ROUTE_EXISTS'
										}
									]
								}
							: { status: 404, body: {} }
					);

				// Book two back-to-back appointments on 2026-10-03 for Alpha with a 30 min gap at two different spots
				// Under Haversine (close spots), 30 min gap is fine; under 90-min cached Google Routes leg, the 2nd is unreachable.
				const spotA = { lat: 40.7128, lng: -74.006 };
				const spotB = { lat: 40.7306, lng: -73.9866 };
				const created = yield* ops.act({
					'bookings.create': [
						{
							customer: CUSTOMER,
							service: SERVICE,
							address,
							location: spotA,
							preference: 'any',
							repeat: 'once',
							appointments: [
								{
									slot: {
										start: Instant.make('2026-10-03T08:00:00.000Z'),
										end: Instant.make('2026-10-03T10:00:00.000Z')
									},
									address,
									location: spotA,
									skill: 'hvac_service',
									provider: ALPHA,
									attention: 'none'
								}
							]
						},
						{
							customer: CUSTOMER_TWO,
							service: SERVICE,
							address: '200 Harbor Road, Unit 202',
							location: spotB,
							preference: 'any',
							repeat: 'once',
							appointments: [
								{
									slot: {
										start: Instant.make('2026-10-03T10:30:00.000Z'),
										end: Instant.make('2026-10-03T12:30:00.000Z')
									},
									address: '200 Harbor Road, Unit 202',
									location: spotB,
									skill: 'hvac_service',
									provider: ALPHA,
									attention: 'none'
								}
							]
						}
					]
				});
				committed(created);
				const apptIds = created.records
					.filter((r) => r.model === 'appointments')
					.map((r) => fixtureId('appointments', r.id));
				const secondAppt = present(apptIds[1]);

				yield* t.run_due();

				// Google Routes legs were cached in drive_times
				const legs = yield* Schema.decodeUnknownEffect(Schema.Struct({ drive_times: Rows }))(
					yield* admin.query({ drive_times: { limit: 100 } })
				);
				expect(legs.drive_times.rows.length).toBeGreaterThan(0);

				// Second appointment was moved off Alpha because real 90m travel made 10:30 unreachable
				const moved = yield* appointmentRow(t, secondAppt);
				expect(moved.provider).not.toBe(ALPHA);
			})
	);

	it.effect(
		'enforces portal_visitor and cross-customer RBAC, prepares quotes, handles slot contention fallback, and expires quotes',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				const admin = yield* t.as(t.admin);
				const ops = yield* desk(t);

				// Publish openings and verify portal_visitor can read active services & openings, but NOT private tables
				expect((yield* runAutomation(t, admin.run('publish_openings', {}, JobResult))).state).toBe(
					'succeeded'
				);
				const visitor = yield* t.visitor('portal');
				const publicData = yield* Schema.decodeUnknownEffect(
					Schema.Struct({ services: Rows, openings: Rows })
				)(
					yield* visitor.query({
						services: { output: 'portal', limit: 20 },
						openings: { output: 'portal', limit: 200 }
					})
				);
				expect(publicData.services.rows.length).toBeGreaterThan(0);
				expect(publicData.openings.rows.length).toBeGreaterThan(0);
				expect(
					yield* Effect.flip(visitor.query({ customers: { output: 'customer', limit: 1 } }))
				).toMatchObject({ _tag: 'ReadFailed' });
				expect(
					yield* Effect.flip(
						visitor.act({
							'services.create': [
								{ name: 'Unauthorized', skill: 'hvac', duration_minutes: 60, price: '10.00' }
							]
						})
					)
				).toMatchObject({ _tag: 'ActRefused' });

				// Cross-customer isolation: Customer Two cannot see Customer One's bookings/appointments or run staff automations
				const customerTwo = yield* t.as(
					t.member(['customer'], {
						external: true,
						phone: phoneTwo,
						party: { model: 'customers', id: CUSTOMER_TWO }
					})
				);
				const c2Read = yield* Schema.decodeUnknownEffect(
					Schema.Struct({
						bookings: Schema.Struct({
							rows: Schema.Array(Schema.Struct({ customer: Schema.String }))
						}),
						appointments: Rows
					})
				)(
					yield* customerTwo.query({
						bookings: { output: 'customer', limit: 50 },
						appointments: {
							output: 'customer',
							where: { id: { in: [CHECKED, DRIVEN] } },
							limit: 50
						}
					})
				);
				expect(c2Read.bookings.rows.every((r) => r.customer === CUSTOMER_TWO)).toBe(true);
				expect(c2Read.appointments.rows).toHaveLength(0);
				expect(
					yield* Effect.flip(
						customerTwo.run('appointments_cancel', { targets: [CHECKED] }, Schema.Unknown)
					)
				).toMatchObject({ _tag: 'ActRefused' });

				// Customer One quote binding + portal_intake booking + fallback to follow_up when slot fills
				const customer = yield* t.as(
					t.member(['customer'], {
						external: true,
						phone,
						party: { model: 'customers', id: CUSTOMER }
					})
				);
				const request = (
					over: Partial<ActInput<'booking_requests.create'>[number]> = {}
				): ActInput<'booking_requests.create'>[number] => ({
					name: 'Fixture Customer One',
					phone,
					address,
					service: SERVICE,
					repeat: 'once',
					start: WEDNESDAY_10,
					availability: QUOTE,
					...over
				});

				// Denied: mismatched address and spoofed phone are refused with zero rows created
				expect(
					yield* Effect.flip(
						customer.act({ 'booking_requests.create': [request({ address: 'Another address' })] })
					)
				).toMatchObject({ _tag: 'ActRefused' });
				expect(
					yield* Effect.flip(
						customer.act({ 'booking_requests.create': [request({ phone: '+15550199999' })] })
					)
				).toMatchObject({ _tag: 'ActRefused', field: 'phone' });

				// A live quote, then fill all providers on that day before submitting -> follow_up
				const liveQuote = yield* customer.run(
					'portal_quote',
					{ address, location: { lat: 40.7128, lng: -74.006 }, service: SERVICE, repeat: 'once' },
					Schema.Struct({ quote: Schema.String, starts: Schema.Array(Schema.String) })
				);
				const liveQuoteId = fixtureId('availability_requests', liveQuote.quote);
				// the customer's own number is on it: no one else's call can write one for them
				const kept = yield* Schema.decodeUnknownEffect(
					Schema.Struct({ availability_requests: Rows })
				)(
					yield* admin.query({
						availability_requests: { where: { id: { eq: liveQuoteId } }, limit: 1 }
					})
				);
				expect(kept.availability_requests.rows).toMatchObject([
					{ phone, starts: liveQuote.starts }
				]);
				expect(
					yield* Effect.flip(
						ops.run('portal_quote', { address, service: SERVICE, repeat: 'once' }, Schema.Unknown)
					)
				).toMatchObject({ _tag: 'ActRefused' });
				expect(liveQuote.starts.length).toBeGreaterThan(0);

				// Valid bound request against seeded QUOTE succeeds automatically
				committed(yield* customer.act({ 'booking_requests.create': [request()] }));
				expect((yield* t.run_due()).failed).toEqual([]);
				const firstReq = yield* Schema.decodeUnknownEffect(
					Schema.Struct({ booking_requests: Rows })
				)(
					yield* admin.query({
						booking_requests: { where: { availability: { eq: QUOTE } } }
					})
				);
				expect(firstReq.booking_requests.rows).toMatchObject([{ status: 'booked' }]);

				// Now mark both providers off on 2026-10-05 and submit a request against liveQuote -> falls back to follow_up
				const targetStart = Instant.unsafe(
					present(
						liveQuote.starts.find((s) => s.startsWith('2026-10-05')) ?? liveQuote.starts.at(-1)
					)
				);
				const targetDay = PlainDate.unsafe(targetStart.slice(0, 10));
				committed(
					yield* ops.act({
						'provider_time_off.create': [
							{ provider: ALPHA, period: { from: targetDay, to: targetDay }, reason: 'leave' },
							{ provider: CHARLIE, period: { from: targetDay, to: targetDay }, reason: 'leave' }
						]
					})
				);
				committed(
					yield* customer.act({
						'booking_requests.create': [request({ start: targetStart, availability: liveQuoteId })]
					})
				);
				yield* t.run_due();
				const fallbackReq = yield* Schema.decodeUnknownEffect(
					Schema.Struct({ booking_requests: Rows })
				)(
					yield* admin.query({
						booking_requests: { where: { availability: { eq: liveQuoteId } } }
					})
				);
				expect(fallbackReq.booking_requests.rows).toMatchObject([{ status: 'follow_up' }]);

				// Quote expires after 15 minutes
				t.clock.advance('16min');
				expect(
					yield* Effect.flip(customer.act({ 'booking_requests.create': [request()] }))
				).toMatchObject({
					_tag: 'ActRefused',
					key: 'errors.availability_changed'
				});
			})
	);

	it.effect(
		'normalizes service skills, marks late cancellations, and deactivates providers cleanly',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				const ops = yield* desk(t);
				const admin = yield* t.as(t.admin);

				// Service skill normalization and blank refusal
				expect(
					yield* Effect.flip(
						ops.act({
							'services.create': [
								{ name: 'Invalid Service', skill: '   ', duration_minutes: 60, price: '50.00' }
							]
						})
					)
				).toMatchObject({ _tag: 'ActRefused', key: 'errors.skill_required' });
				committed(
					yield* ops.act({
						'services.create': [
							{
								name: 'Electrical Safety Audit',
								category: 'Electrical',
								skill: '  Electrical Audit ',
								duration_minutes: 60,
								price: '95.00'
							}
						]
					})
				);
				const createdService = yield* Schema.decodeUnknownEffect(
					Schema.Struct({
						services: Schema.Struct({
							rows: Schema.Array(Schema.Struct({ skill: Schema.String }))
						})
					})
				)(yield* admin.query({ services: { where: { name: { eq: 'Electrical Safety Audit' } } } }));
				expect(present(createdService.services.rows[0]).skill).toBe('electrical_audit');

				// Late cancellation within 24h free_change_hours flags late_cancellation = true
				const soonBooking = yield* ops.act({
					'bookings.create': [
						{
							customer: CUSTOMER,
							service: SERVICE,
							address,
							location: { lat: 40.7128, lng: -74.006 },
							preference: 'any',
							repeat: 'once',
							appointments: [
								{
									slot: {
										start: Instant.make('2026-09-29T14:00:00.000Z'),
										end: Instant.make('2026-09-29T15:30:00.000Z')
									},
									address,
									location: { lat: 40.7128, lng: -74.006 },
									skill: 'hvac_service',
									provider: CHARLIE,
									attention: 'none'
								}
							]
						}
					]
				});
				committed(soonBooking);
				const soonApptId = fixtureId(
					'appointments',
					present(soonBooking.records.find((r) => r.model === 'appointments')).id
				);
				yield* ops.run('appointments_cancel', { targets: [soonApptId] }, Schema.Unknown);
				expect(yield* appointmentRow(t, soonApptId)).toMatchObject({
					status: 'cancelled',
					late_cancellation: true
				});

				// Deactivating an active provider sets status = inactive and rejects a second deactivation
				yield* ops.run(
					'providers_deactivate',
					{ targets: [ALPHA], last_day: PlainDate.make('2026-09-29') },
					Schema.Unknown
				);
				const alphaRow = yield* Schema.decodeUnknownEffect(
					Schema.Struct({
						providers: Schema.Struct({
							rows: Schema.Array(
								Schema.Struct({
									status: Schema.String,
									inactive_since: Schema.NullOr(Schema.String)
								})
							)
						})
					})
				)(yield* admin.query({ providers: { where: { id: { eq: ALPHA } } } }));
				expect(present(alphaRow.providers.rows[0])).toEqual({
					status: 'inactive',
					inactive_since: '2026-09-29'
				});
				expect(
					yield* Effect.flip(
						ops.run(
							'providers_deactivate',
							{ targets: [ALPHA], last_day: PlainDate.make('2026-09-29') },
							Schema.Unknown
						)
					)
				).toMatchObject({
					_tag: 'ActRefused',
					key: 'errors.provider_already_inactive',
					values: { name: 'Fixture Provider Alpha' }
				});
			})
	);
});

layer(TestWorkspace.layer({ root: `${process.cwd()}/`, now: '2026-09-29T08:00:00.000Z' }), {
	excludeTestServices: true
})('scheduling lead and reply deadlines', (it) => {
	it.effect('refreshes GPS on a write and expires the fix at its freshness deadline', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			const admin = yield* t.as(t.admin);
			const { providers } = yield* Schema.decodeUnknownEffect(
				Schema.Struct({
					providers: Schema.Struct({
						rows: Schema.Array(Schema.Struct({ revision: Schema.Int }))
					})
				})
			)(yield* admin.query({ providers: { where: { id: { eq: CHARLIE } } } }));
			committed(
				yield* admin.act({
					'providers.update': [
						{
							target: { id: CHARLIE, revision: present(providers.rows[0]).revision },
							set: { last_location: { lat: 40.71, lng: -74.0 } }
						}
					]
				})
			);
			yield* t.run_due();
			expect((yield* appointmentRow(t, DRIVEN)).eta_minutes).not.toBeNull();
			t.clock.advance('14min');
			yield* t.run_due();
			expect((yield* appointmentRow(t, DRIVEN)).eta_minutes).not.toBeNull();
			t.clock.advance('1min');
			yield* t.run_due();
			expect(yield* appointmentRow(t, DRIVEN)).toMatchObject({
				eta_minutes: null,
				attention: 'eta_risk'
			});
		})
	);

	it.effect('arms a booking shift prompt and follows its reply deadline without a sweep', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			const ops = yield* desk(t);
			const booking = yield* ops.act({
				'bookings.create': [
					{
						customer: CUSTOMER,
						service: SERVICE,
						address,
						preference: 'any',
						repeat: 'once',
						appointments: [
							{
								slot: {
									start: Instant.make('2026-09-30T11:00:00.000Z'),
									end: Instant.make('2026-09-30T12:00:00.000Z')
								},
								address,
								skill: 'hvac_service',
								provider: ALPHA
							}
						]
					}
				]
			});
			committed(booking);
			const id = fixtureId(
				'appointments',
				present(booking.records.find((r) => r.model === 'appointments')).id
			);
			yield* t.run_due();
			t.clock.set('2026-09-30T08:29:00.000Z');
			yield* t.run_due();
			expect((yield* appointmentRow(t, id)).shift_check).toBe('not_due');
			t.clock.advance('1min');
			yield* t.run_due();
			expect((yield* appointmentRow(t, id)).shift_check).toBe('asked');
			t.clock.advance('9min');
			yield* t.run_due();
			expect((yield* appointmentRow(t, id)).shift_check).toBe('asked');
			t.clock.advance('1min');
			yield* t.run_due();
			expect(yield* appointmentRow(t, id)).toMatchObject({
				shift_check: 'no_response',
				provider: null
			});
		})
	);
});

layer(TestWorkspace.layer({ root: process.cwd() + '/', now: '2026-09-29T08:00:00.000Z' }), {
	excludeTestServices: true
})('mobile scheduling', (it) => {
	it.effect('enforces GPS settings and accepts one delayed rating from the verified customer', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			const admin = yield* t.as(t.admin);

			const customer = yield* t.as(
				t.member(['customer'], {
					external: true,
					phone,
					party: { model: 'customers', id: CUSTOMER }
				})
			);
			const other = yield* t.as(
				t.member(['customer'], {
					external: true,
					phone: phoneTwo,
					party: { model: 'customers', id: CUSTOMER_TWO }
				})
			);
			const member = t.member(['provider']);
			const revisionOf = Effect.fnUntraced(function* () {
				const page = yield* Schema.decodeUnknownEffect(
					Schema.Struct({
						providers: Schema.Struct({
							rows: Schema.Array(Schema.Struct({ revision: Schema.Int }))
						})
					})
				)(
					yield* admin.query({
						providers: { where: { id: { eq: CHARLIE } }, fields: ['revision'] }
					})
				);
				return present(page.providers.rows[0]).revision;
			});
			committed(
				yield* admin.act({
					'providers.update': [
						{
							target: { id: CHARLIE, revision: yield* revisionOf() },
							set: { user: fixtureId('sys_user', member.id) }
						}
					]
				})
			);
			const charlie = yield* t.as(member);
			const report = (revision: number) =>
				charlie.act({
					'providers.update': [
						{
							target: { id: CHARLIE, revision },
							set: { last_location: { lat: 40.7, lng: -74 } }
						}
					]
				});
			committed(yield* report(yield* revisionOf()));
			const charlieRev = yield* revisionOf();
			for (const status of ['in_progress', 'completed'] as const) {
				const { revision } = yield* appointmentRow(t, DRIVEN);
				committed(
					yield* charlie.act({
						'appointments.update': [{ target: { id: DRIVEN, revision }, set: { status } }]
					})
				);
			}
			const done = yield* appointmentRow(t, DRIVEN);
			const rate = (revision: number): ActInput<'appointments.update'> => [
				{ target: { id: DRIVEN, revision }, set: { rating: 2 } }
			];
			const updateRules = Effect.fnUntraced(function* (delay: number, url: string) {
				const page = yield* Schema.decodeUnknownEffect(
					Schema.Struct({
						scheduling_settings: Schema.Struct({
							rows: Schema.Array(Schema.Struct({ revision: Schema.Int }))
						})
					})
				)(yield* admin.query({ scheduling_settings: { limit: 1 } }));
				return yield* admin.act({
					'scheduling_settings.update': [
						{
							target: {
								id: fixtureId('scheduling_settings', '019b76dc-1b18-7000-9fb2-8d92cb205fc3'),
								revision: present(page.scheduling_settings.rows[0]).revision
							},
							set: {
								rating_prompt: 'history',
								rating_delay_hours: delay,
								google_review_url: url,
								share_location: false
							}
						}
					]
				});
			});
			const submit = () => customer.act({ 'appointments.update': rate(done.revision) });
			expect(yield* Effect.flip(submit())).toMatchObject({ _tag: 'ActRefused' });
			expect(
				yield* Effect.flip(updateRules(0, 'https://g.page.example.com/r/test/review'))
			).toMatchObject({ _tag: 'ActRefused' });
			const link = 'https://g.page/r/example/review';
			committed(yield* updateRules(1, link));
			expect(yield* Effect.flip(submit())).toMatchObject({ _tag: 'ActRefused' });
			expect(yield* Effect.flip(report(charlieRev))).toMatchObject({
				_tag: 'ActRefused',
				key: 'app.provider.sharing_paused'
			});
			committed(yield* updateRules(0, link));
			expect(
				yield* Effect.flip(other.act({ 'appointments.update': rate(done.revision) }))
			).toMatchObject({ _tag: 'ActRefused' });
			committed(yield* submit());
			const rated = yield* appointmentRow(t, DRIVEN);
			expect(
				yield* Effect.flip(customer.act({ 'appointments.update': rate(rated.revision) }))
			).toMatchObject({ _tag: 'ActRefused' });
			expect(
				yield* customer.query({
					appointments: { output: 'customer', where: { id: { eq: DRIVEN } }, fields: ['rating'] }
				})
			).toMatchObject({ appointments: { rows: [{ rating: 2 }] } });
		})
	);
});
