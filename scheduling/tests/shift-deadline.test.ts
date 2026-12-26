import { expect, layer } from '@effect/vitest';
import { Instant, type WriteInput } from '@norbital-ai/fuselage';
import { committed, TestWorkspace } from '@norbital-ai/fuselage-cli/test';
import { Effect, Schema } from 'effect';
import { appointmentRow, fixtureId, present } from './test-runtime.js';

const SERVICE = fixtureId('services', '019ad736-e778-7000-b1fe-861d5e541192');
const CUSTOMER = fixtureId('customers', '019ad736-f330-7000-a470-f87a20a7b895');
const CUSTOMER_TWO = fixtureId('customers', '019ad736-f330-7000-a470-f87a20a7b896');
const ALPHA = fixtureId('providers', '019b76dc-1f00-7000-a3bb-dd6cc8f5ac58');
const CHARLIE = fixtureId('providers', '019b76dc-22e8-7000-a81d-cf841de9d389');
/** Charlie's 08:45 UTC appointment: confirmed, with an arrival estimate from the provider's position. */
const DRIVEN = fixtureId('appointments', '019b76dc-1348-7000-8bfd-cd9a22600c91');
const phone = '+15550100101';
const phoneTwo = '+15550100102';
const address = '100 Market Street, Suite 101';

layer(TestWorkspace.layer({ root: `${process.cwd()}/`, now: '2026-09-29T08:00:00.000Z' }), {
	excludeTestServices: true
})('scheduling lead and reply deadlines', (it) => {
	it.effect('refreshes GPS on a write and expires the fix at its freshness deadline', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			const admin = yield* t.as(t.admin);
			const providers = yield* Schema.decodeUnknownEffect(
				Schema.Struct({
					rows: Schema.Array(Schema.Struct({ revision: Schema.Int }))
				})
			)(yield* admin.query.providers({ name: 'default', where: { id: { eq: CHARLIE } } }));
			committed(
				yield* admin.update.providers([
					{
						target: { id: CHARLIE, revision: present(providers.rows[0]).revision },
						set: { last_location: { lat: 40.71, lng: -74.0 } }
					}
				])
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

	it.effect(
		'prompts at most once per (provider, day) and inherits confirmation on same-day additions',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				const ops = yield* t.as(t.member(['operations']));
				const booking = yield* ops.create.bookings([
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
							},
							{
								slot: {
									start: Instant.make('2026-09-30T14:00:00.000Z'),
									end: Instant.make('2026-09-30T15:00:00.000Z')
								},
								address,
								skill: 'hvac_service',
								provider: ALPHA
							}
						]
					}
				]);
				committed(booking);
				const [firstId, secondId] = booking.records
					.filter((r) => r.model === 'appointments')
					.map((r) => fixtureId('appointments', r.id));
				const first = present(firstId);
				const second = present(secondId);

				yield* t.run_due();
				t.clock.set('2026-09-30T08:29:00.000Z');
				yield* t.run_due();
				expect((yield* appointmentRow(t, first)).shift_check).toBe('not_due');
				t.clock.advance('1min');
				yield* t.run_due();
				expect((yield* appointmentRow(t, first)).shift_check).toBe('asked');
				expect((yield* appointmentRow(t, second)).shift_check).toBe('not_due');

				yield* ops.run(
					'appointments_answer_shift',
					{ targets: [first], answer: 'confirmed' },
					Schema.Unknown
				);
				expect((yield* appointmentRow(t, second)).shift_check).toBe('confirmed');
				const lateAdd = yield* ops.create.bookings([
					{
						customer: CUSTOMER,
						service: SERVICE,
						address,
						preference: 'any',
						repeat: 'once',
						appointments: [
							{
								slot: {
									start: Instant.make('2026-09-30T16:00:00.000Z'),
									end: Instant.make('2026-09-30T17:00:00.000Z')
								},
								address,
								skill: 'hvac_service',
								provider: ALPHA
							}
						]
					}
				]);
				committed(lateAdd);
				const third = fixtureId(
					'appointments',
					present(lateAdd.records.find((r) => r.model === 'appointments')).id
				);
				yield* t.run_due();
				expect((yield* appointmentRow(t, third)).shift_check).toBe('confirmed');

				const nextDay = yield* ops.create.bookings([
					{
						customer: CUSTOMER,
						service: SERVICE,
						address,
						preference: 'any',
						repeat: 'once',
						appointments: [
							{
								slot: {
									start: Instant.make('2026-10-01T11:00:00.000Z'),
									end: Instant.make('2026-10-01T12:00:00.000Z')
								},
								address,
								skill: 'hvac_service',
								provider: ALPHA
							}
						]
					}
				]);
				committed(nextDay);
				const dayTwo = fixtureId(
					'appointments',
					present(nextDay.records.find((r) => r.model === 'appointments')).id
				);
				yield* t.run_due();
				t.clock.set('2026-10-01T08:30:00.000Z');
				yield* t.run_due();
				expect((yield* appointmentRow(t, dayTwo)).shift_check).toBe('asked');
				t.clock.advance('9min');
				yield* t.run_due();
				expect((yield* appointmentRow(t, dayTwo)).shift_check).toBe('asked');
				t.clock.advance('1min');
				yield* t.run_due();
				expect(yield* appointmentRow(t, dayTwo)).toMatchObject({
					shift_check: 'no_response',
					provider: null
				});
			})
	);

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
						rows: Schema.Array(Schema.Struct({ revision: Schema.Int }))
					})
				)(yield* admin.query.providers({ name: 'default', where: { id: { eq: CHARLIE } } }));
				return present(page.rows[0]).revision;
			});
			committed(
				yield* admin.update.providers([
					{
						target: { id: CHARLIE, revision: yield* revisionOf() },
						set: { user: fixtureId('sys_user', member.id) }
					}
				])
			);
			const charlie = yield* t.as(member);
			const report = (revision: number) =>
				charlie.update.providers([
					{
						target: { id: CHARLIE, revision },
						set: { last_location: { lat: 40.7, lng: -74 } }
					}
				]);
			committed(yield* report(yield* revisionOf()));
			const charlieRev = yield* revisionOf();
			for (const status of ['in_progress', 'completed'] as const) {
				const { revision } = yield* appointmentRow(t, DRIVEN);
				committed(
					yield* charlie.update.appointments([
						{ target: { id: DRIVEN, revision }, set: { status } }
					])
				);
			}
			const done = yield* appointmentRow(t, DRIVEN);
			const rate = (revision: number): WriteInput<'appointments.update'> => [
				{ target: { id: DRIVEN, revision }, set: { rating: 2 } }
			];
			const updateRules = Effect.fnUntraced(function* (delay: number, url: string) {
				const page = yield* Schema.decodeUnknownEffect(
					Schema.Struct({
						rows: Schema.Array(Schema.Struct({ revision: Schema.Int }))
					})
				)(yield* admin.query.scheduling_settings({ name: 'default', limit: 1 }));
				return yield* admin.update.scheduling_settings([
					{
						target: {
							id: fixtureId('scheduling_settings', '019b76dc-1b18-7000-9fb2-8d92cb205fc3'),
							revision: present(page.rows[0]).revision
						},
						set: {
							rating_prompt: 'history',
							rating_delay_hours: delay,
							google_review_url: url,
							share_location: false
						}
					}
				]);
			});
			const submit = () => customer.update.appointments(rate(done.revision));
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
			expect(yield* Effect.flip(other.update.appointments(rate(done.revision)))).toMatchObject({
				_tag: 'ActRefused'
			});
			committed(yield* submit());
			const rated = yield* appointmentRow(t, DRIVEN);
			expect(yield* Effect.flip(customer.update.appointments(rate(rated.revision)))).toMatchObject({
				_tag: 'ActRefused'
			});
			expect(
				yield* customer.query.appointments({
					name: 'customer',
					where: { id: { eq: DRIVEN } },
					omit: ['provider', 'booking']
				})
			).toMatchObject({ rows: [{ rating: 2 }] });
		})
	);
});
