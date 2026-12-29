import { Effect, Schema } from 'effect';
import { Instant, PlainDate, sync } from '@norbital-ai/fuselage';
import { extractCalendarEvent } from '../../../service/calendar/+service.js';
import { GoogleEvent } from '../../../service/calendar/io.js';

const decodeSource = Schema.decodeUnknownEffect(GoogleEvent);

/**
 * Syncs each configured calendar of each member's account into normalized `calendar_entries` rows.
 * A cancellation keeps the entry's last fields and marks `event_status: 'cancelled'`.
 */
export default sync('calendar_entries', 'google_calendar', {
	with: 'google_calendar',
	policies: ['calendar_import'],
	partitions: 'calendars',
	read: function* ({ instance, partition, items }, ctx) {
		if (partition === null) return yield* ctx.refuse('errors.calendar_partition_missing');
		if (items.length === 0) return { rows: [] };
		const calendar_id = partition;
		const cancelledIds = items.flatMap((event) => (event.status === 'cancelled' ? [event.id] : []));
		const { integration, cancelled } = yield* Effect.all(
			{
				integration: ctx.query.sys_integration({
					name: 'default',
					where: { id: { eq: instance } },
					limit: 1,
					omit: ['status']
				}),
				cancelled:
					cancelledIds.length === 0
						? Effect.succeed({ rows: [] })
						: ctx.query.calendar_entries({
								name: 'event',
								where: {
									account: { eq: instance },
									calendar_id: { eq: calendar_id },
									external_id: { in: cancelledIds }
								}
							})
			},
			{ concurrency: 'unbounded' }
		);
		const source_user = integration.rows[0]?.owner;
		if (source_user == null) return yield* ctx.refuse('errors.calendar_not_personal');
		const held = new Set(cancelled.rows.map((entry) => entry.external_id));
		const rows = yield* Effect.forEach(items, (event) =>
			Effect.gen(function* () {
				if (event.status === 'cancelled')
					return held.has(event.id)
						? [
								{
									$id: event.id,
									account: instance,
									calendar_id,
									external_id: event.id,
									event_status: 'cancelled' as const
								}
							]
						: [];
				const parsed = yield* decodeSource(event.source).pipe(
					Effect.catch((error) =>
						ctx.refuse('errors.calendar_event_unreadable', { values: { error: error.message } })
					)
				);
				const meta = extractCalendarEvent(parsed);
				return [
					{
						$id: event.id,
						account: instance,
						calendar_id,
						external_id: event.id,
						source_user,
						subject: event.summary ?? '(Untitled event)',
						description: event.description,
						location: event.location,
						web_url: event.url,
						event_status: event.status,
						start_at: 'at' in event.start ? Instant.unsafe(event.start.at) : null,
						end_at: 'at' in event.end ? Instant.unsafe(event.end.at) : null,
						start_on: 'date' in event.start ? PlainDate.unsafe(event.start.date) : null,
						end_on: 'date' in event.end ? PlainDate.unsafe(event.end.date) : null,
						start_zone: 'at' in event.start ? event.start.zone : null,
						end_zone: 'at' in event.end ? event.end.zone : null,
						...meta
					}
				];
			})
		);
		return { rows: rows.flat() };
	}
});
