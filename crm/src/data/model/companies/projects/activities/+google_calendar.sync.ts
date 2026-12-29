import { Effect, Schema } from 'effect';
import { sync } from '@norbital-ai/fuselage';
import { type FacilityFailure, type Unavailable } from '@norbital-ai/fuselage/errors';
import { eventIdOf } from '../../../../../service/calendar/+service.js';
import { GoogleEvent } from '../../../../../service/calendar/io.js';

type Answer = { readonly status: number; readonly body: unknown; readonly message: string };
const answered = <A>(request: Effect.Effect<A, FacilityFailure | Unavailable>) =>
	request.pipe(
		Effect.map((body): Answer => ({ status: 200, body, message: '' })),
		Effect.catchTag('FacilityFailure', (failure) =>
			failure.status !== undefined &&
			failure.status >= 400 &&
			failure.status < 500 &&
			failure.status !== 429
				? Effect.succeed<Answer>({ status: failure.status, body: null, message: failure.message })
				: Effect.fail(failure)
		)
	);
const OUTPUT = { kind: 'json', optional: true } as const;

export default sync('activities', 'google_calendar', {
	with: 'google_calendar',
	policies: ['calendar_activities'],
	write: function* (changes, ctx) {
		const eventOf = (answer: Answer) =>
			Schema.decodeUnknownEffect(GoogleEvent)(answer.body).pipe(
				Effect.catch((error) =>
					ctx.refuse('errors.calendar_event_unreadable', { values: { error: error.message } })
				)
			);
		const acks = [];
		for (const { op, row, changed, $id, $version, instance } of changes) {
			const isLocalCalendarEdit =
				op !== 'delete' &&
				row.kind === 'meeting' &&
				row.calendar_account === instance &&
				row.calendar_revision !== 0 &&
				(op !== 'update' || changed.includes('calendar_revision'));
			if (!isLocalCalendarEdit) {
				acks.push(null);
				continue;
			}
			const times =
				row.scheduled_start_at != null && row.scheduled_end_at != null
					? {
							start: { dateTime: row.scheduled_start_at },
							end: { dateTime: row.scheduled_end_at }
						}
					: row.scheduled_start_on != null && row.scheduled_end_on != null
						? { start: { date: row.scheduled_start_on }, end: { date: row.scheduled_end_on } }
						: null;
			const isLinkedInGoogle =
				$id !== null ||
				row.external_id != null ||
				row.source_calendar != null ||
				row.calendar_etag != null;
			const cancel = row.status === 'cancelled';
			if (cancel ? !isLinkedInGoogle : times === null) {
				acks.push(null);
				continue;
			}
			const id = row.external_id ?? eventIdOf(row.id);
			const events = `/calendars/${encodeURIComponent(row.calendar_id ?? 'primary')}/events`,
				one = `${events}/${encodeURIComponent(id)}`;
			const query = { sendUpdates: row.calendar_notify ? 'all' : 'none' };
			const revision = String(row.calendar_revision);
			const body = (event: GoogleEvent | null) => ({
				summary: row.subject,
				description: row.detail ?? '',
				location: row.location ?? '',
				...(times ?? {}),
				// guests keep their answers; the calendar's own entry and those who declined stay, as the meeting lists neither
				attendees: [
					...(event?.attendees ?? []).filter(
						(attendee) =>
							attendee.self === true ||
							(attendee.responseStatus === 'declined' &&
								!(row.attendees ?? []).some((email) => email === attendee.email?.toLowerCase()))
					),
					...(row.attendees ?? []).map(
						(email) =>
							event?.attendees?.find(
								(attendee) => attendee.self !== true && attendee.email?.toLowerCase() === email
							) ?? { email }
					)
				],
				extendedProperties: {
					private: { norbital_activity: row.id, norbital_revision: revision }
				},
				...(event?.status === 'cancelled' ? { status: 'confirmed' } : {})
			});
			const acknowledged = Effect.fnUntraced(function* (answer: Answer) {
				const event = yield* eventOf(answer);
				return {
					id: row.id,
					$id: id,
					...(event.etag === undefined ? {} : { $version: event.etag })
				};
			});

			if (!isLinkedInGoogle && !cancel) {
				const made = yield* answered(
					ctx.request({
						method: 'POST',
						path: events,
						query,
						body: { id, ...body(null) },
						output: OUTPUT
					})
				);
				if (made.status < 300) {
					acks.push(yield* acknowledged(made));
					continue;
				}
				if (made.status !== 409)
					return yield* ctx.refuse('errors.calendar_refused', {
						values: { status: made.status, message: made.message }
					});
			}
			const got = yield* answered(ctx.request({ method: 'GET', path: one, output: OUTPUT }));
			if (got.status === 404 || got.status === 410) {
				if (cancel) {
					acks.push({ id: row.id, $id: id });
					continue;
				}
				return yield* ctx.refuse('errors.calendar_deleted');
			}
			if (got.status >= 300)
				return yield* ctx.refuse('errors.calendar_refused', {
					values: { status: got.status, message: got.message }
				});
			const event = yield* eventOf(got);
			if (!cancel && event.extendedProperties?.private?.['norbital_revision'] === revision) {
				acks.push(yield* acknowledged(got));
				continue;
			}
			const seen = [$version, row.calendar_etag].filter((etag) => etag != null);
			if (seen.length > 0 && (event.etag === undefined || !seen.includes(event.etag)))
				return yield* ctx.refuse('errors.calendar_changed');
			const ifMatch = event.etag === undefined ? {} : { headers: { 'if-match': event.etag } };
			if (cancel) {
				const gone = yield* answered(
					ctx.request({ method: 'DELETE', path: one, query, ...ifMatch, output: OUTPUT })
				);
				if (gone.status < 300 || gone.status === 404 || gone.status === 410) {
					acks.push({ id: row.id, $id: id });
					continue;
				}
				return gone.status === 412
					? yield* ctx.refuse('errors.calendar_changed')
					: yield* ctx.refuse('errors.calendar_refused', {
							values: { status: gone.status, message: gone.message }
						});
			}
			const patched = yield* answered(
				ctx.request({
					method: 'PATCH',
					path: one,
					query,
					...ifMatch,
					body: body(event),
					output: OUTPUT
				})
			);
			if (patched.status < 300) {
				acks.push(yield* acknowledged(patched));
				continue;
			}
			return patched.status === 412
				? yield* ctx.refuse('errors.calendar_changed')
				: yield* ctx.refuse('errors.calendar_refused', {
						values: { status: patched.status, message: patched.message }
					});
		}
		return acks;
	}
});
