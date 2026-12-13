import { expect, layer } from '@effect/vitest';
import { sha256_hex, Instant } from '@norbital-ai/fuselage';
import { TestWorkspace } from '@norbital-ai/fuselage-cli/test';
import { DateTime, Effect, Schema } from 'effect';
import { fixtureId } from './test-runtime.js';

const start = Instant.make('2026-10-20T10:00:00.000Z');
const deadline = '2026-10-06T10:05:00.000Z';

// Begin after the fixture appointments have ended so they cannot set an earlier route deadline.
layer(TestWorkspace.layer({ root: `${process.cwd()}/`, now: '2026-09-30T08:00:00.000Z' }), {
	excludeTestServices: true
})('drive plan deadlines', (it) => {
	it.effect('checks a booking on write and once when its appointment enters the horizon', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			const ops = yield* t.as(t.member(['operations']));
			const address = '100 Market Street';
			const result = yield* ops.act({
				'bookings.create': [
					{
						customer: fixtureId('customers', '019ad736-f330-7000-a470-f87a20a7b895'),
						service: fixtureId('services', '019ad736-e778-7000-b1fe-861d5e541192'),
						address,
						preference: 'any',
						repeat: 'once',
						appointments: [
							{
								slot: { start, end: Instant.make('2026-10-20T11:00:00.000Z') },
								address,
								skill: 'hvac_service',
								provider: fixtureId('providers', '019b76dc-1f00-7000-a3bb-dd6cc8f5ac58'),
								attention: 'none'
							}
						]
					}
				]
			});
			expect(result.kind).toBe('committed');
			const jobs = () =>
				t.db.rows(Schema.Struct({ state: Schema.String, due_ms: Schema.Number }), {
					text: `SELECT state, (extract(epoch from due_at) * 1000)::double precision AS due_ms
					FROM sys_run WHERE automation = 'check_drives' AND (key = $1 OR run_key = $1)`,
					params: [`fuselage.schedule:check_drives:${sha256_hex('check_drives:deadline')}`]
				});
			yield* t.run_due();
			const queued = yield* jobs();
			expect(queued).toEqual([
				{ state: 'queued', due_ms: DateTime.toEpochMillis(DateTime.makeUnsafe(deadline)) }
			]);

			t.clock.set('2026-10-06T09:59:00.000Z');
			yield* t.run_due();
			expect(yield* jobs()).toEqual(queued);
			t.clock.set(deadline);
			yield* t.run_due();
			expect(yield* jobs()).toMatchObject([{ state: 'succeeded' }]);
		})
	);
});

// The horizon scan stops one week past the horizon: a later appointment wakes the run at that week's
// end instead of being found by a scan of every future appointment.
layer(TestWorkspace.layer({ root: `${process.cwd()}/`, now: '2026-09-30T08:00:00.000Z' }), {
	excludeTestServices: true
})('drive plan deadlines past the scan window', (it) => {
	it.effect('wakes when the scan window has passed for an appointment beyond it', () =>
		Effect.gen(function* () {
			const t = yield* TestWorkspace;
			const ops = yield* t.as(t.member(['operations']));
			const address = '100 Market Street';
			const result = yield* ops.act({
				'bookings.create': [
					{
						customer: fixtureId('customers', '019ad736-f330-7000-a470-f87a20a7b895'),
						service: fixtureId('services', '019ad736-e778-7000-b1fe-861d5e541192'),
						address,
						preference: 'any',
						repeat: 'once',
						appointments: [
							{
								slot: {
									start: Instant.make('2026-11-17T10:00:00.000Z'),
									end: Instant.make('2026-11-17T11:00:00.000Z')
								},
								address,
								skill: 'hvac_service',
								provider: fixtureId('providers', '019b76dc-1f00-7000-a3bb-dd6cc8f5ac58'),
								attention: 'none'
							}
						]
					}
				]
			});
			expect(result.kind).toBe('committed');
			yield* t.run_due();
			// Horizon 14 days + one week scanned: the window has passed for the run a week from now.
			expect(
				yield* t.db.rows(Schema.Struct({ state: Schema.String, due_ms: Schema.Number }), {
					text: `SELECT state, (extract(epoch from due_at) * 1000)::double precision AS due_ms
					FROM sys_run WHERE automation = 'check_drives' AND (key = $1 OR run_key = $1)`,
					params: [`fuselage.schedule:check_drives:${sha256_hex('check_drives:deadline')}`]
				})
			).toEqual([
				{
					state: 'queued',
					due_ms: DateTime.toEpochMillis(DateTime.makeUnsafe('2026-10-07T08:05:00.000Z'))
				}
			]);
		})
	);
});
