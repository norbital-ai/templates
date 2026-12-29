// Pure zero-runtime-dep Google Calendar event normalization, participant extraction, and change detection service.

export type CalendarPersonLike = {
	readonly email?: string | undefined;
	readonly displayName?: string | undefined;
	readonly self?: boolean | undefined;
	readonly organizer?: boolean | undefined;
	readonly optional?: boolean | undefined;
	readonly responseStatus?: string | undefined;
};

export type GoogleEventLike = {
	readonly etag?: string | undefined;
	readonly attendees?: readonly CalendarPersonLike[] | undefined;
	readonly organizer?: CalendarPersonLike | undefined;
	readonly extendedProperties?:
		{ readonly private?: Readonly<Record<string, string>> | undefined } | undefined;
};

export const eventIdOf = (activity: string): string =>
	activity.toLowerCase().replace(/[^0-9a-v]/g, '');

const normalizedEmail = (person: CalendarPersonLike | undefined): string | null => {
	if (person === undefined || person.self === true || person.responseStatus === 'declined')
		return null;
	const clean = person.email?.trim().toLowerCase() ?? '';
	return clean === '' ? null : clean;
};

/** Extracts only the four normalized metadata fields CRM persists on `calendar_entries`. */
export const extractCalendarEvent = (event: GoogleEventLike) => {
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

export type SyncedCalendarField = (typeof SYNCED)[number];

export const syncedChange = (
	input: { readonly [K in SyncedCalendarField]?: unknown },
	before: { readonly [K in SyncedCalendarField]?: unknown }
): boolean =>
	SYNCED.some(
		(field) =>
			input[field] !== undefined &&
			JSON.stringify(input[field]) !== JSON.stringify(before[field] ?? null)
	);
