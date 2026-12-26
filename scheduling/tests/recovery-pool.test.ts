import { expect, layer } from '@effect/vitest';
import { Instant, PlainDate, type Id } from '@norbital-ai/fuselage';
import { committed, TestWorkspace, type Kit } from '@norbital-ai/fuselage-cli/test';
import { DateTime, Effect, Schema } from 'effect';
import { fixtureId, present } from './test-runtime.js';

const SERVICE = fixtureId('services', '019ad736-e778-7000-b1fe-861d5e541192');
const CUSTOMER = fixtureId('customers', '019ad736-f330-7000-a470-f87a20a7b895');
const ALPHA = fixtureId('providers', '019b76dc-1f00-7000-a3bb-dd6cc8f5ac58');
const CHARLIE = fixtureId('providers', '019b76dc-22e8-7000-a81d-cf841de9d389');
const address = '100 Market Street, Suite 101';
const location = { lat: 40.7128, lng: -74.006 };

const AppointmentPage = Schema.Struct({
	rows: Schema.Array(
		Schema.Struct({
			id: Schema.String,
			revision: Schema.Int,
			provider: Schema.NullOr(Schema.String),
			proposed_provider: Schema.NullOr(Schema.String),
			proposed_slot: Schema.NullOr(
				Schema.Struct({ start: Schema.String, end: Schema.NullOr(Schema.String) })
			),
			attention: Schema.String
		})
	)
});

const ProviderPage = Schema.Struct({
	rows: Schema.Array(
		Schema.Struct({
			id: Schema.String,
			revision: Schema.Int,
			status: Schema.String,
			inactive_since: Schema.NullOr(Schema.String)
		})
	)
});

const appointmentRow = Effect.fnUntraced(function* (t: Kit, target: Id<'appointments'>) {
	const admin = yield* t.as(t.admin);
	const page = yield* Schema.decodeUnknownEffect(AppointmentPage)(
		yield* admin.query.appointments({ name: 'row', where: { id: { eq: target } }, limit: 1 })
	);
	return present(page.rows[0]);
});

const providerRow = Effect.fnUntraced(function* (t: Kit, target: Id<'providers'>) {
	const admin = yield* t.as(t.admin);
	const page = yield* Schema.decodeUnknownEffect(ProviderPage)(
		yield* admin.query.providers({ name: 'default', where: { id: { eq: target } }, limit: 1 })
	);
	return present(page.rows[0]);
});

const book = Effect.fnUntraced(function* (
	t: Kit,
	start: Parameters<typeof Instant.make>[0],
	end: Parameters<typeof Instant.make>[0],
	provider: Id<'providers'> | null
) {
	const ops = yield* t.as(t.member(['operations']));
	const result = yield* ops.create.bookings([
		{
			customer: CUSTOMER,
			service: SERVICE,
			address,
			location,
			preference: 'any',
			repeat: 'once',
			appointments: [
				{
					slot: { start: Instant.make(start), end: Instant.make(end) },
					address,
					location,
					skill: 'hvac_service',
					...(provider === null
						? { attention: 'unassigned' as const }
						: { provider, attention: 'none' as const })
				}
			]
		}
	]);
	committed(result);
	return fixtureId(
		'appointments',
		present(result.records.find((r) => r.model === 'appointments')).id
	);
});

layer(TestWorkspace.layer({ root: `${process.cwd()}/`, now: '2026-09-29T08:00:00.000Z' }), {
	excludeTestServices: true
})('recovery pool, board transitions, and deactivation', (it) => {
	it.effect('never double-proposes and frees superseded proposals during batch recommend', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			const ops = yield* t.as(t.member(['operations']));
			const first = yield* book(t, '2026-09-30T10:00:00.000Z', '2026-09-30T11:00:00.000Z', null);
			const second = yield* book(t, '2026-09-30T10:00:00.000Z', '2026-09-30T11:00:00.000Z', null);
			yield* ops.run('appointments_recommend', { targets: [first, second] }, Schema.Unknown);
			const proposed = [
				(yield* appointmentRow(t, first)).proposed_provider,
				(yield* appointmentRow(t, second)).proposed_provider
			];
			expect([...proposed].sort()).toEqual([ALPHA, CHARLIE].sort());

			yield* ops.run('appointments_recommend', { targets: [first, second] }, Schema.Unknown);
			const reproposed = [
				(yield* appointmentRow(t, first)).proposed_provider,
				(yield* appointmentRow(t, second)).proposed_provider
			];
			expect([...reproposed].sort()).toEqual([ALPHA, CHARLIE].sort());
		})
	);

	it.effect('keeps attention and proposal holds coherent across Board drags', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			const ops = yield* t.as(t.member(['operations']));
			const unassigned = yield* book(
				t,
				'2026-10-02T10:00:00.000Z',
				'2026-10-02T11:00:00.000Z',
				null
			);
			yield* ops.run('appointments_recommend', { targets: [unassigned] }, Schema.Unknown);
			const withProp = yield* appointmentRow(t, unassigned);
			expect(withProp.attention).toBe('awaiting_approval');
			expect(withProp.proposed_provider).not.toBeNull();
			const otherProvider = withProp.proposed_provider === ALPHA ? CHARLIE : ALPHA;

			committed(
				yield* ops.update.appointments([
					{
						target: { id: unassigned, revision: withProp.revision },
						set: { provider: otherProvider }
					}
				])
			);
			const staffed = yield* appointmentRow(t, unassigned);
			expect(staffed).toMatchObject({
				provider: otherProvider,
				attention: 'none',
				proposed_provider: null,
				proposed_slot: null
			});

			committed(
				yield* ops.update.appointments([
					{ target: { id: unassigned, revision: staffed.revision }, set: { provider: null } }
				])
			);
			expect(yield* appointmentRow(t, unassigned)).toMatchObject({
				provider: null,
				attention: 'unassigned',
				proposed_provider: null,
				proposed_slot: null
			});
		})
	);

	it.effect(
		'blocks direct deactivation, reserves deactivation proposals, and avoids past slots',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				const ops = yield* t.as(t.member(['operations']));
				const admin = yield* t.as(t.admin);
				const alphasFuture = yield* book(
					t,
					'2026-10-03T10:00:00.000Z',
					'2026-10-03T11:00:00.000Z',
					ALPHA
				);
				const alphasNear = yield* book(
					t,
					'2026-09-29T08:30:00.000Z',
					'2026-09-29T09:30:00.000Z',
					ALPHA
				);

				const alphaRev = (yield* providerRow(t, ALPHA)).revision;
				expect(
					yield* Effect.flip(
						ops.update.providers([
							{ target: { id: ALPHA, revision: alphaRev }, set: { status: 'inactive' } }
						])
					)
				).toMatchObject({ _tag: 'ActRefused' });

				expect(
					yield* Effect.flip(
						admin.update.providers([
							{ target: { id: ALPHA, revision: alphaRev }, set: { status: 'inactive' } }
						])
					)
				).toMatchObject({ _tag: 'ActRefused', key: 'errors.provider_has_appointments' });

				yield* ops.run(
					'providers_deactivate',
					{ targets: [ALPHA], last_day: PlainDate.make('2026-09-28') },
					Schema.Unknown
				);
				const futureProp = yield* appointmentRow(t, alphasFuture);
				expect(futureProp).toMatchObject({
					provider: null,
					proposed_provider: CHARLIE,
					attention: 'provider_inactive'
				});
				const nearProp = yield* appointmentRow(t, alphasNear);
				if (nearProp.proposed_slot !== null) {
					expect(
						DateTime.toEpochMillis(DateTime.makeUnsafe(nearProp.proposed_slot.start))
					).toBeGreaterThan(
						DateTime.toEpochMillis(DateTime.makeUnsafe('2026-09-29T08:00:00.000Z'))
					);
				}

				expect(
					yield* Effect.flip(
						ops.run(
							'bookings_book',
							{
								customer: CUSTOMER,
								service: SERVICE,
								preference: 'preferred',
								providers: [CHARLIE],
								start: Instant.make('2026-10-03T10:00:00.000Z'),
								repeat: 'once',
								appointments: 1
							},
							Schema.Unknown
						)
					)
				).toMatchObject({ _tag: 'ActRefused', key: 'errors.no_provider_for_occurrence' });

				const inactiveAlpha = yield* providerRow(t, ALPHA);
				committed(
					yield* ops.update.providers([
						{ target: { id: ALPHA, revision: inactiveAlpha.revision }, set: { status: 'active' } }
					])
				);
				expect(yield* providerRow(t, ALPHA)).toMatchObject({
					status: 'active',
					inactive_since: null
				});
			})
	);

	it.effect('never proposes a provider being deactivated in the same run as a replacement', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			const ops = yield* t.as(t.member(['operations']));
			const alphas = yield* book(t, '2026-10-06T10:00:00.000Z', '2026-10-06T11:00:00.000Z', ALPHA);
			const charlies = yield* book(
				t,
				'2026-10-07T10:00:00.000Z',
				'2026-10-07T11:00:00.000Z',
				CHARLIE
			);
			yield* ops.run(
				'providers_deactivate',
				{ targets: [ALPHA, CHARLIE], last_day: PlainDate.make('2026-10-05') },
				Schema.Unknown
			);
			for (const id of [alphas, charlies])
				expect(yield* appointmentRow(t, id)).toMatchObject({
					provider: null,
					proposed_provider: null,
					attention: 'provider_inactive'
				});
		})
	);
});
