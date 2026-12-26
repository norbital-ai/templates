// Two-way Google Calendar on the real workspace against a fake Google Calendar API: cancellations keep their
// meeting, HQ meetings write back through the write sync's `call` (guests emailed only when asked), a stale etag
// yields to Google and is surfaced, and HQ's own writes coming back are linked, never applied again or echoed out.
import { Context, Effect, Layer, Schema } from 'effect';
import { expect, it } from '@effect/vitest';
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

/** One calendar as Google keeps it: every write a new etag and a new change for the sync token to replay. */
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
		/** Someone edits the event in Google itself. */
		edit: (id: string, change: Event) => {
			const current = events.get(id);
			if (current === undefined) throw new Error(`no Google event ${id}`);
			return put({ ...current, ...change });
		}
	};
};

it.live(
	'a meeting is one record both ways: HQ writes it to Google, Google changes and cancellations come back, nothing echoes',
	() =>
		Effect.gen(function* () {
			const services = yield* Layer.build(
				TestWorkspace.layer({ root: `${process.cwd()}/`, now: '2026-10-12T08:00:00.000Z' })
			);
			const t = Context.get(services, TestWorkspace);
			const admin = yield* t.as(t.admin);
			const google = fakeGoogle();
			t.fakes.links.answer = google.answer;
			t.fakes.links.page = google.page;
			const alice = yield* member(t, ['sales', 'crm']),
				bob = yield* member(t, ['sales', 'crm']);
			const account = yield* (yield* t.as(alice)).create.sys_integration([
				{
					integration: 'google_calendar',
					name: 'Google Calendar',
					owner: alice.id
				}
			]);
			const accountId = committed(account).of('sys_integration').id;
			// `seed/test` holds the client's PIC, client@example.test
			// a client appointment made in Google itself
			google.events.set('visit', {
				id: 'visit',
				etag: '"g1"',
				status: 'confirmed',
				summary: 'Client visit',
				attendees: [{ email: 'client@example.test' }, { email: 'me@example.test', self: true }],
				start: { dateTime: '2026-10-15T01:00:00Z' },
				end: { dateTime: '2026-10-15T02:00:00Z' }
			});
			const feed = Effect.fnUntraced(function* (_step: string) {
				yield* t.syncs.read('calendar_entries.sync.google_calendar');
				yield* t.run_due();
			});
			const meeting = (id: Id<'activities'>) =>
				admin.query
					.activities({ name: 'row', where: { id: { eq: id } }, limit: 1 })
					.pipe(Effect.map((answer) => answer.rows[0] ?? null));

			// created in HQ: inserted once into the owner's primary calendar under the activity's own id, guests not emailed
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

			// the feed: the insert comes back linked to its meeting (never a second activity or a write); the visit is imported
			yield* feed('first');
			const entries = (yield* (yield* t.as(alice)).query.calendar_entries({ name: 'default' }))
				.rows;
			expect(entries).toHaveLength(2);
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
			// an edit by anyone but the calendar's owner would write to their calendar: refused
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

			// Google moved on before HQ's edit reached it: the sync refuses and rolls back the edit, then reads Google's version.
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

			// cancelled in Google: the meeting is cancelled and kept
			google.edit('visit', { status: 'cancelled' });
			yield* feed('cancelled');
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
			yield* feed('unknown guest');
			const { company_id } = required(
				(yield* admin.query.contacts({
					name: 'default',
					where: { email: { eq: 'client@example.test' } }
				})).rows[0]
			);
			committed(
				yield* admin.create.contacts([
					{ full_name: 'New Guest', email: 'new@example.test', company_id: required(company_id).id }
				])
			);
			google.edit('dropped', { status: 'cancelled' });
			met('review', 'new@example.test');
			yield* feed('known guest');
			const later = (yield* admin.query.activities({
				name: 'row',
				where: { external_id: { in: ['dropped', 'review'] } }
			})).rows;
			expect(later).toMatchObject([{ external_id: 'review', status: 'open' }]);
		}).pipe(Effect.scoped)
);

it.live(
	'an event Google answers that HQ cannot read is refused, never acknowledged without its version',
	() =>
		Effect.gen(function* () {
			const services = yield* Layer.build(
				TestWorkspace.layer({ root: `${process.cwd()}/`, now: '2026-10-12T08:00:00.000Z' })
			);
			const t = Context.get(services, TestWorkspace);
			const admin = yield* t.as(t.admin);
			const google = fakeGoogle();
			// once garbled, Google's answer to a PATCH carries an etag that is not text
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
			const alice = yield* member(t, ['sales', 'crm']);
			const account = yield* (yield* t.as(alice)).create.sys_integration([
				{ integration: 'google_calendar', name: 'Google Calendar', owner: alice.id }
			]);
			if (account.kind !== 'committed') throw new Error(JSON.stringify(account));
			const created = yield* (yield* t.as(alice)).create.activities([
				{
					kind: 'meeting',
					subject: 'Kick-off',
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

			garbled = true;
			const edited = yield* (yield* t.as(alice)).update.activities([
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
		}).pipe(Effect.scoped)
);
