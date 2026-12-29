// Thin Effect Schema and Fuselage ID decoding adapter for Google Calendar sync.
import { id_of } from '@norbital-ai/fuselage';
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

const ActivityId = id_of('activities');

export const activityIdOf = (raw: string | null | undefined) =>
	Option.getOrNull(Schema.decodeUnknownOption(ActivityId)(raw));
