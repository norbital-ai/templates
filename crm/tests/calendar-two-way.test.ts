// Two-way Google Calendar on the real workspace against a fake Google Calendar API: cancellations keep their
// meeting, HQ meetings write back through the write sync's `call` (guests emailed only when asked), a stale etag
// yields to Google and is surfaced, HQ's own writes coming back are linked, and mixed-case attendee emails replay.
import { Effect, Schema } from 'effect';
import { expect, layer } from '@effect/vitest';
import { committed, TestWorkspace } from '@norbital-ai/fuselage-cli/test';
import type { Json } from '@norbital-ai/fuselage/engine';
import { Instant, type Id } from '@norbital-ai/fuselage';
import { eventIdOf } from '../src/lib/calendar.js';
import { member, required, nativeId } from './workspace.js';

type Event = { [key: string]: Json };
const JsonObject = Schema.decodeUnknownSync(Schema.JsonObject);
const Op = Schema.decodeUnknownSync(
	Schema.Struct({
		method: Schema.String,
		path: Schema.String,
		query: Schema.optionalKey(Schema.Record(Schema.String, Schema.Json)),
		headers: Schema.optionalKey(Schema.Record(Schema.String, Schema.Json)),
		body: Schema.optionalKey(Schema.Json)
	})
);
const Time = Schema.decodeUnknownSync(
	Schema.Struct({
		dateTime: Schema.optionalKey(Schema.String),
		date: Schema.optionalKey(Schema.String),
		timeZone: Schema.optionalKey(Schema.String)
	})
);

const fakeGoogle = () => {
	const events = new Map<string, Event>();
	const log: string[] = [];
	const calls: { method: string; path: string; sendUpdates: Json; ifMatch: Json }[] = [];
	let version = 0;
	const put = (event: Event) => {
		const next: Event = {
			...event,
			etag: `"v${++version}"`,
			updated: `2026-10-12T08:00:${version}Z`
		};
		events.set(String(next['id']), next);
		log.push(String(next['id']));
		return next;
	};
	const time = (value: Json | undefined) => {
		const t = Time(value ?? {});
		return t.date === undefined
			? { at: new Date(t.dateTime ?? 0).toISOString(), zone: t.timeZone ?? null }
			: { date: t.date };
	};
	const item = (event: Event) => ({
		id: String(event['id']),
		summary: typeof event['summary'] === 'string' ? event['summary'] : null,
		description: typeof event['description'] === 'string' ? event['description'] : null,
		location: typeof event['location'] === 'string' ? event['location'] : null,
		url: null,
		status: event['status'] === 'cancelled' ? 'cancelled' : 'confirmed',
		start: time(event['start']),
		end: time(event['end']),
		source: event
	});
	const answer = (_instance: string, raw: Json) =>
		Effect.sync((): Json => {
			const op = Op(raw);
			const [, , calendar, , id] = op.path.split('/').map(decodeURIComponent);
			calls.push({
				method: op.method,
				path: op.path,
				sendUpdates: op.query?.['sendUpdates'] ?? null,
				ifMatch: op.headers?.['if-match'] ?? null
			});
			if (calendar !== 'primary') return { status: 404, body: null };
			const body = op.body === undefined ? {} : JsonObject(op.body);
			if (op.method === 'POST') {
				const key = String(body['id']);
				if (events.has(key)) return { status: 409, body: null };
				return { status: 200, body: put({ ...body, status: 'confirmed' }) };
			}
			const current = id === undefined ? undefined : events.get(id);
			if (current === undefined) return { status: 404, body: null };
			const match = op.headers?.['if-match'];
			if (match !== undefined && match !== current['etag']) return { status: 412, body: null };
			if (op.method === 'GET') return { status: 200, body: current };
			if (op.method === 'DELETE') {
				put({ ...current, status: 'cancelled' });
				return { status: 204, body: null };
			}
			return { status: 200, body: put({ ...current, ...body }) };
		});
	const page = (_instance: string, _feed: string, _partition: string, cursor: Json | null) =>
		Effect.sync(() => {
			const from = cursor === null ? null : Number(JsonObject(cursor)['sync']);
			const ids =
				from === null
					? [...events.keys()]
					: [...new Set(log.slice(from))].filter((id) => events.has(id));
			return {
				items: ids.flatMap((id) => {
					const event = events.get(id);
					return event === undefined ? [] : [item(event)];
				}),
				cursor: { sync: log.length },
				more: false,
				...(from === null ? { snapshot: 'end' as const } : {})
			};
		});
	return {
		events,
		calls,
		answer,
		page,
		edit: (id: string, change: Event) => {
			const current = events.get(id);
			if (current === undefined) throw new Error(`no Google event ${id}`);
			return put({ ...current, ...change });
		}
	};
};

layer(TestWorkspace.layer({ root: `${process.cwd()}/`, now: '2026-10-12T08:00:00.000Z' }), {
	excludeTestServices: true
})('calendar two-way', (it) => {
	it.effect(
		'a meeting is one record both ways: HQ writes it to Google, Google changes and cancellations come back, and mixed-case attendee emails replay cleanly',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				const admin = yield* t.as(t.admin);
				const google = fakeGoogle();
				t.fakes.links.answer = google.answer;
				t.fakes.links.page = google.page;
				const alice = yield* member(t, ['sales', 'crm']),
					bob = yield* member(t, ['sales', 'crm']);
				const account = yield* (yield* t.as(alice)).create.sys_integration([
					{ integration: 'google_calendar', name: 'Google Calendar', owner: alice.id }
				]);
				const accountId = committed(account).of('sys_integration').id;

				google.events.set('visit', {
					id: 'visit',
					etag: '"g1"',
					status: 'confirmed',
					summary: 'Client visit',
					attendees: [{ email: 'client@example.test' }, { email: 'me@example.test', self: true }],
					start: { dateTime: '2026-10-15T01:00:00Z' },
					end: { dateTime: '2026-10-15T02:00:00Z' }
				});
				google.events.set('mixed-case-visit', {
					id: 'mixed-case-visit',
					etag: '"g2"',
					status: 'confirmed',
					summary: 'Mixed Case Discovery',
					attendees: [{ email: 'Alice.Case@Replay.TEST' }],
					start: { dateTime: '2026-10-16T01:00:00Z' },
					end: { dateTime: '2026-10-16T02:00:00Z' }
				});

				const feed = Effect.fnUntraced(function* () {
					yield* t.syncs.read('calendar_entries.sync.google_calendar', { instance: accountId });
					yield* t.run_due();
				});
				const meeting = (id: Id<'activities'>) =>
					admin.query
						.activities({ name: 'row', where: { id: { eq: id } }, limit: 1 })
						.pipe(Effect.map((answer) => answer.rows[0] ?? null));

				const created = yield* (yield* t.as(alice)).create.activities([
					{
						kind: 'meeting',
						subject: 'Kick-off',
						scheduled_start_at: Instant.make('2026-10-15T01:00:00.000Z'),
						scheduled_end_at: Instant.make('2026-10-15T02:00:00.000Z'),
						location: 'Studio',
						attendees: ['client@example.test']
					}
				]);
				const id = committed(created).of('activities').id;
				expect(yield* meeting(id)).toMatchObject({
					calendar_account: accountId,
					calendar_id: 'primary',
					calendar_revision: 1,
					$sync: { google_calendar: { status: 'pending' } }
				});
				yield* t.run_due();
				const eventId = eventIdOf(id);
				expect(google.calls).toEqual([
					{
						method: 'POST',
						path: '/calendars/primary/events',
						sendUpdates: 'none',
						ifMatch: null
					}
				]);
				expect(google.events.get(eventId)).toMatchObject({
					summary: 'Kick-off',
					location: 'Studio',
					attendees: [{ email: 'client@example.test' }],
					extendedProperties: { private: { norbital_activity: id, norbital_revision: '1' } }
				});
				expect(yield* meeting(id)).toMatchObject({
					calendar_etag: null,
					$sync: { google_calendar: { status: 'ok' } }
				});

				yield* feed();
				const entries = (yield* (yield* t.as(alice)).query.calendar_entries({
					name: 'default',
					where: { account: { eq: accountId } }
				})).rows;
				expect(entries).toHaveLength(3);
				const kickoff = yield* meeting(id);
				expect(kickoff).toMatchObject({ subject: 'Kick-off', calendar_etag: '"v1"' });
				expect(entries.map((entry) => entry.id)).toContain(kickoff?.source_calendar);
				const imported = (yield* admin.query.activities({
					name: 'row',
					where: { external_id: { eq: 'visit' } }
				})).rows;
				expect(imported).toHaveLength(1);
				const visit = nativeId('activities', required(imported[0]).id);
				expect(imported[0]).toMatchObject({
					attendees: ['client@example.test'],
					calendar_etag: '"g1"',
					calendar_revision: 0
				});
				expect(google.calls).toHaveLength(1);

				// Mixed-case Google attendee email was normalized to lowercase on calendar_entries; adding a contact
				// replays and imports the meeting cleanly.
				expect(
					(yield* admin.query.activities({
						name: 'row',
						where: { external_id: { eq: 'mixed-case-visit' } }
					})).rows
				).toHaveLength(0);
				const replayCompany = committed(
					yield* admin.create.companies([{ name: 'Replay Case Co' }])
				).of('companies').id;
				yield* admin.create.contacts([
					{
						full_name: 'Alice Case',
						email: 'alice.case@replay.test',
						company_id: replayCompany
					}
				]);
				yield* t.run_due();
				expect(
					(yield* admin.query.activities({
						name: 'row',
						where: { external_id: { eq: 'mixed-case-visit' } }
					})).rows
				).toMatchObject([{ company: replayCompany, subject: 'Mixed Case Discovery' }]);

				expect(
					yield* Effect.flip(
						(yield* t.as(bob)).update.activities([
							{
								target: yield* t.target('activities', visit),
								set: { subject: 'Not my calendar' }
							}
						])
					)
				).toMatchObject({
					_tag: 'ActRefused',
					key: 'errors.calendar_owner_only'
				});

				google.edit(eventId, { summary: 'Renamed in Google' });
				const raced = yield* (yield* t.as(alice)).update.activities([
					{ target: yield* t.target('activities', id), set: { subject: 'Renamed in HQ' } }
				]);
				if (raced.kind !== 'committed') throw new Error(JSON.stringify(raced));
				yield* t.run_due();
				expect(google.calls.slice(1).map((call) => call.method)).toEqual(['GET']);
				expect(google.events.get(eventId)).toMatchObject({ summary: 'Renamed in Google' });
				expect(yield* meeting(id)).toMatchObject({
					subject: 'Kick-off',
					$sync: {
						google_calendar: {
							status: 'failed',
							message: expect.stringContaining('Google Calendar changed this meeting')
						}
					}
				});

				google.edit('visit', { status: 'cancelled' });
				yield* feed();
				expect(yield* meeting(visit)).toMatchObject({
					subject: 'Client visit',
					status: 'cancelled',
					calendar_status: 'cancelled'
				});

				// an appointment with someone HQ did not know is no meeting of its; cancelled once they are a contact, it is none still
				const { id: _id, etag: _etag, ...like } = required(google.events.get('visit'));
				const met = (id: string, email: string) => {
					google.events.set(id, { ...like, id, attendees: [{ email }] });
					google.edit(id, { status: 'confirmed', summary: id });
				};
				met('dropped', 'new@example.test');
				yield* feed();
				yield* admin.create.contacts([
					{ full_name: 'New Guest', email: 'new@example.test', company_id: replayCompany }
				]);
				google.edit('dropped', { status: 'cancelled' });
				met('review', 'new@example.test');
				yield* feed();
				const later = (yield* admin.query.activities({
					name: 'row',
					where: { external_id: { in: ['dropped', 'review'] } }
				})).rows;
				expect(later).toMatchObject([{ external_id: 'review', status: 'open' }]);

				// a guest who declined is no guest of the meeting, and an edit in HQ leaves their answer with Google
				const declined = { email: 'busy@example.test', responseStatus: 'declined' };
				google.edit(eventId, { attendees: [{ email: 'client@example.test' }, declined] });
				yield* feed();
				expect(yield* meeting(id)).toMatchObject({ attendees: ['client@example.test'] });
				yield* (yield* t.as(alice)).update.activities([
					{ target: yield* t.target('activities', id), set: { location: 'Client office' } }
				]);
				yield* t.run_due();
				expect(google.events.get(eventId)).toMatchObject({
					location: 'Client office',
					attendees: expect.arrayContaining([declined])
				});
			})
	);

	it.effect(
		'an event Google answers that HQ cannot read is refused, never acknowledged without its version',
		() =>
			Effect.gen(function* () {
				const t = yield* TestWorkspace;
				const admin = yield* t.as(t.admin);
				const google = fakeGoogle();
				let garbled = false;
				t.fakes.links.answer = (instance, raw) =>
					google
						.answer(instance, raw)
						.pipe(
							Effect.map((reply) =>
								garbled && Op(raw).method === 'PATCH'
									? { ...JsonObject(reply), body: { etag: 7 } }
									: reply
							)
						);
				t.fakes.links.page = google.page;
				const carol = yield* member(t, ['sales', 'crm']);
				const account = yield* (yield* t.as(carol)).create.sys_integration([
					{ integration: 'google_calendar', name: 'Carol Calendar', owner: carol.id }
				]);
				const carolAccount = committed(account).of('sys_integration').id;
				const writtenInstances = new Set<string>();
				t.fakes.links.answer = (instance, raw) => {
					writtenInstances.add(instance);
					return google
						.answer(instance, raw)
						.pipe(
							Effect.map((reply) =>
								garbled && Op(raw).method === 'PATCH'
									? { ...JsonObject(reply), body: { etag: 7 } }
									: reply
							)
						);
				};
				const created = yield* (yield* t.as(carol)).create.activities([
					{
						kind: 'meeting',
						subject: 'Kick-off Carol',
						scheduled_start_at: Instant.make('2026-10-15T01:00:00.000Z'),
						scheduled_end_at: Instant.make('2026-10-15T02:00:00.000Z')
					}
				]);
				const id = committed(created).of('activities').id;
				const meeting = admin.query
					.activities({ name: 'row', where: { id: { eq: id } }, limit: 1 })
					.pipe(Effect.map((answer) => answer.rows[0] ?? null));
				yield* t.run_due();
				expect(yield* meeting).toMatchObject({ $sync: { google_calendar: { status: 'ok' } } });
				// Multi-user isolation: Carol's meeting writes only to Carol's calendar, never Alice's.
				expect([...writtenInstances]).toEqual([carolAccount]);

				garbled = true;
				const edited = yield* (yield* t.as(carol)).update.activities([
					{ target: yield* t.target('activities', id), set: { subject: 'Agenda changed' } }
				]);
				if (edited.kind !== 'committed') throw new Error(JSON.stringify(edited));
				yield* t.run_due();
				expect(yield* meeting).toMatchObject({
					$sync: {
						google_calendar: {
							status: 'failed',
							message: expect.stringContaining('cannot read')
						}
					}
				});
			})
	);
});
