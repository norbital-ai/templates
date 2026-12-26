import {
	id_of,
	instance_id,
	type CreateInput,
	type Row,
	type StoredRow
} from '@norbital-ai/fuselage';
import { Option, Schema } from 'effect';

const Time = Schema.Struct({
	dateTime: Schema.optionalKey(Schema.String),
	date: Schema.optionalKey(Schema.String),
	timeZone: Schema.optionalKey(Schema.String)
});

const Person = Schema.Struct({
	email: Schema.optionalKey(Schema.String),
	displayName: Schema.optionalKey(Schema.String),
	self: Schema.optionalKey(Schema.Boolean),
	organizer: Schema.optionalKey(Schema.Boolean),
	optional: Schema.optionalKey(Schema.Boolean),
	responseStatus: Schema.optionalKey(Schema.String)
});

/** Google Calendar event fields CRM decodes at the sync boundary. */
export const GoogleEvent = Schema.Struct({
	id: Schema.optionalKey(Schema.String),
	etag: Schema.optionalKey(Schema.String),
	status: Schema.optionalKey(Schema.String),
	summary: Schema.optionalKey(Schema.String),
	description: Schema.optionalKey(Schema.String),
	location: Schema.optionalKey(Schema.String),
	start: Schema.optionalKey(Time),
	end: Schema.optionalKey(Time),
	attendees: Schema.optionalKey(Schema.Array(Person)),
	organizer: Schema.optionalKey(Person),
	extendedProperties: Schema.optionalKey(
		Schema.Struct({ private: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)) })
	)
});
export type GoogleEvent = typeof GoogleEvent.Type;

export const eventIdOf = (activity: string) => activity.toLowerCase().replace(/[^0-9a-v]/g, '');

const ActivityId = id_of('activities');

export const activityIdOf = (raw: string | null | undefined) =>
	Option.getOrNull(Schema.decodeUnknownOption(ActivityId)(raw));

const normalizedEmail = (person: typeof Person.Type | undefined): string | null => {
	if (person === undefined || person.self === true || person.responseStatus === 'declined')
		return null;
	const clean = person.email?.trim().toLowerCase() ?? '';
	return clean === '' ? null : clean;
};

/** Extracts only the four normalized metadata fields CRM persists on `calendar_entries`. */
export const extractCalendarEvent = (event: GoogleEvent) => {
	const attendee_emails = [
		...new Set(
			(event.attendees ?? []).flatMap((attendee) => {
				const email = normalizedEmail(attendee);
				return email === null ? [] : [email];
			})
		)
	];
	return {
		etag: event.etag ?? null,
		norbital_activity: event.extendedProperties?.private?.['norbital_activity'] ?? null,
		organizer_email: normalizedEmail(event.organizer),
		attendee_emails
	};
};

/** All non-self, non-declined participant emails on a normalized calendar entry. */
export const participantEmails = (entry: {
	readonly organizer_email: string | null;
	readonly attendee_emails: readonly string[] | null;
}): string[] => [
	...new Set([
		...(entry.attendee_emails ?? []),
		...(entry.organizer_email == null ? [] : [entry.organizer_email])
	])
];

export const calendarAccountOf = (row: Pick<Row<'sys_integration'>, 'id' | 'integration'>) =>
	instance_id('google_calendar', row);

const SYNCED = [
	'subject',
	'detail',
	'location',
	'attendees',
	'scheduled_start_at',
	'scheduled_end_at',
	'scheduled_start_on',
	'scheduled_end_on',
	'status'
] as const;

export const syncedChange = (
	input: { readonly [K in (typeof SYNCED)[number]]?: CreateInput<'activities'>[K] },
	before: Pick<StoredRow<'activities'>, (typeof SYNCED)[number]>
) =>
	SYNCED.some(
		(field) =>
			input[field] !== undefined &&
			JSON.stringify(input[field]) !== JSON.stringify(before[field] ?? null)
	);
