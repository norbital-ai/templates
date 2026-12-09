/**
 * Recovery plans many appointments in one pool: a pick made for one appointment holds its provider
 * for the next, and providers leaving together never stand in for each other.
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
const address = '100 Market Street, Suite 101';
const location = { lat: 40.7128, lng: -74.006 };

const AppointmentPage = Schema.Struct({
	appointments: Schema.Struct({
		rows: Schema.Array(
			Schema.Struct({
				id: Schema.String,
				provider: Schema.NullOr(Schema.String),
				proposed_provider: Schema.NullOr(Schema.String),
				attention: Schema.String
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

/** Book one appointment over `start`–`end`, held by `provider` or unassigned. */
const book = Effect.fnUntraced(function* (
	t: Kit,
	start: Parameters<typeof Instant.make>[0],
	end: Parameters<typeof Instant.make>[0],
	provider: Id<'providers'> | null
) {
	const ops = yield* t.as(t.member(['operations']));
	const result = yield* ops.act({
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
		]
	});
	if (result.kind !== 'committed') throw new Error(JSON.stringify(result));
	return fixtureId(
		'appointments',
		present(result.records.find((r) => r.model === 'appointments')).id
	);
});

layer(TestWorkspace.layer({ root: `${process.cwd()}/`, now: '2026-09-29T08:00:00.000Z' }), {
	excludeTestServices: true
})('recommendations share one pool', (it) => {
	it.effect('never proposes one provider for two appointments at the same time', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			const ops = yield* t.as(t.member(['operations']));
			const first = yield* book(t, '2026-09-30T10:00:00.000Z', '2026-09-30T11:00:00.000Z', null);
			const second = yield* book(t, '2026-09-30T10:00:00.000Z', '2026-09-30T11:00:00.000Z', null);
			const run = yield* runAutomation(
				t,
				ops.run('appointments_recommend', { targets: [first, second] }, JobResult)
			);
			expect(run.state).toBe('succeeded');
			const proposed = [
				(yield* appointmentRow(t, first)).proposed_provider,
				(yield* appointmentRow(t, second)).proposed_provider
			];
			// Alpha and Charlie are both free at 10:00: one each, never the same one twice.
			expect([...proposed].sort()).toEqual([ALPHA, CHARLIE].sort());
		})
	);
});

layer(TestWorkspace.layer({ root: `${process.cwd()}/`, now: '2026-09-29T08:00:00.000Z' }), {
	excludeTestServices: true
})('providers leaving together', (it) => {
	it.effect('never proposes a provider being deactivated in the same run as a replacement', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			const ops = yield* t.as(t.member(['operations']));
			const alphas = yield* book(t, '2026-09-30T10:00:00.000Z', '2026-09-30T11:00:00.000Z', ALPHA);
			const charlies = yield* book(
				t,
				'2026-10-01T10:00:00.000Z',
				'2026-10-01T11:00:00.000Z',
				CHARLIE
			);
			const run = yield* runAutomation(
				t,
				ops.run(
					'providers_deactivate',
					{ targets: [ALPHA, CHARLIE], last_day: PlainDate.make('2026-09-29') },
					JobResult
				)
			);
			expect(run.state).toBe('succeeded');
			// With both leaving, no active provider remains to stand in for either.
			for (const id of [alphas, charlies])
				expect(yield* appointmentRow(t, id)).toMatchObject({
					provider: null,
					proposed_provider: null,
					attention: 'provider_inactive'
				});
		})
	);
});
