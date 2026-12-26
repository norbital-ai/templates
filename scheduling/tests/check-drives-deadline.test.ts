import { expect, layer } from '@effect/vitest';
import { sha256_hex, Instant } from '@norbital-ai/fuselage';
import { committed, TestWorkspace, type Kit } from '@norbital-ai/fuselage-cli/test';
import { DateTime, Effect, Schema } from 'effect';
import { legOf } from '../src/lib/matching.js';
import { fixtureId, present } from './test-runtime.js';

const CUSTOMER = fixtureId('customers', '019ad736-f330-7000-a470-f87a20a7b895');
const SERVICE = fixtureId('services', '019ad736-e778-7000-b1fe-861d5e541192');
const ALPHA = fixtureId('providers', '019b76dc-1f00-7000-a3bb-dd6cc8f5ac58');
const address = '100 Market Street';
const start = Instant.make('2026-10-20T10:00:00.000Z');
const deadline = '2026-10-06T10:05:00.000Z';

const deadlineJobs = (t: Kit) =>
	t.db.rows(Schema.Struct({ state: Schema.String, due_ms: Schema.Number }), {
		text: `SELECT state, (extract(epoch from due_at) * 1000)::double precision AS due_ms
		FROM sys_run WHERE automation = 'check_drives' AND (key = $1 OR run_key = $1)`,
		params: [`fuselage.schedule:check_drives:${sha256_hex('check_drives:deadline')}`]
	});

// Begin after the fixture appointments have ended so they cannot set an earlier route deadline.
layer(TestWorkspace.layer({ root: `${process.cwd()}/`, now: '2026-09-30T08:00:00.000Z' }), {
	excludeTestServices: true
})('drive plan deadlines and mid-day route legs', (it) => {
	it.effect(
		'wakes at the scan-window edge, pulls earlier when a nearer booking arrives, and checks mid-day legs from finished stops',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				const ops = yield* t.as(t.member(['operations']));
				const admin = yield* t.as(t.admin);

				committed(
					yield* ops.create.bookings([
						{
							customer: CUSTOMER,
							service: SERVICE,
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
									provider: ALPHA,
									attention: 'none'
								}
							]
						}
					])
				);
				yield* t.run_due();
				expect(yield* deadlineJobs(t)).toEqual([
					{
						state: 'queued',
						due_ms: DateTime.toEpochMillis(DateTime.makeUnsafe('2026-10-07T08:05:00.000Z'))
					}
				]);

				committed(
					yield* ops.create.bookings([
						{
							customer: CUSTOMER,
							service: SERVICE,
							address,
							preference: 'any',
							repeat: 'once',
							appointments: [
								{
									slot: { start, end: Instant.make('2026-10-20T11:00:00.000Z') },
									address,
									skill: 'hvac_service',
									provider: ALPHA,
									attention: 'none'
								}
							]
						}
					])
				);
				yield* t.run_due();
				const queued = yield* deadlineJobs(t);
				expect(queued).toEqual([
					{ state: 'queued', due_ms: DateTime.toEpochMillis(DateTime.makeUnsafe(deadline)) }
				]);
				t.clock.set('2026-10-06T09:59:00.000Z');
				yield* t.run_due();
				expect(yield* deadlineJobs(t)).toEqual(queued);
				t.clock.set(deadline);
				yield* t.run_due();
				expect(yield* deadlineJobs(t)).toMatchObject([
					{ state: 'succeeded', due_ms: DateTime.toEpochMillis(DateTime.makeUnsafe(deadline)) },
					{ state: 'queued' }
				]);

				const spotA = { lat: 40.76, lng: -73.96 };
				const spotB = { lat: 40.72, lng: -74.0 };
				const stopOneToTwo = present(legOf(spotA, spotB));
				const created = yield* ops.create.bookings([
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
									start: Instant.make('2026-10-08T08:00:00.000Z'),
									end: Instant.make('2026-10-08T09:00:00.000Z')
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
						customer: CUSTOMER,
						service: SERVICE,
						address,
						location: spotB,
						preference: 'any',
						repeat: 'once',
						appointments: [
							{
								slot: {
									start: Instant.make('2026-10-08T09:30:00.000Z'),
									end: Instant.make('2026-10-08T10:30:00.000Z')
								},
								address,
								location: spotB,
								skill: 'hvac_service',
								provider: ALPHA,
								attention: 'none'
							}
						]
					}
				]);
				committed(created);
				const secondAppt = fixtureId(
					'appointments',
					present(created.records.filter((r) => r.model === 'appointments')[1]).id
				);

				t.clock.set('2026-10-08T09:05:00.000Z');
				committed(yield* admin.create.drive_times([{ leg: stopOneToTwo, minutes: 90 }]));
				yield* admin.run('check_drives', {}, Schema.Unknown);
				yield* t.run_due();

				const page = yield* Schema.decodeUnknownEffect(
					Schema.Struct({
						rows: Schema.Array(Schema.Struct({ provider: Schema.NullOr(Schema.String) }))
					})
				)(
					yield* admin.query.appointments({
						name: 'row',
						where: { id: { eq: secondAppt } },
						limit: 1
					})
				);
				expect(present(page.rows[0]).provider).not.toBe(ALPHA);
			})
	);
});
