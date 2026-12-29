// Direct-import formal verification of CRM `src/service/calendar/+service.ts`.
// Proves base32hex event id sanitization, self/declined email filtering & deduplication,
// organizer + attendee union deduplication, and synced-field change detection.
import { eventIdOf, extractCalendarEvent, participantEmails, syncedChange } from './+service.js';

type AttendeeStatus = 'accepted' | 'declined' | 'self';
type EditField = 'none' | 'subject_same' | 'subject_changed' | 'unsynced';

let attendeeStatus: AttendeeStatus = 'accepted';
let editField: EditField = 'none';

export function setCalendarCase(a: AttendeeStatus, e: EditField) {
	attendeeStatus = a;
	editField = e;
}

/** Calendar id sanitization, email extraction/deduplication, and synced-change detection hold. */
export function calendarServiceContractsHold() {
	const id = eventIdOf('ACT-123-XYZ!');
	if (!/^[0-9a-v]+$/.test(id) || id !== 'act123') return false;

	const extracted = extractCalendarEvent({
		etag: '"v1"',
		organizer: { email: 'Boss@Acme.Example', self: false },
		attendees: [
			{
				email: 'Alice@Acme.Example',
				self: attendeeStatus === 'self',
				responseStatus: attendeeStatus === 'declined' ? 'declined' : 'accepted'
			},
			{ email: 'alice@acme.example', self: false, responseStatus: 'accepted' }
		],
		extendedProperties: { private: { norbital_activity: 'act_1' } }
	});
	if (
		extracted.organizer_email !== 'boss@acme.example' ||
		extracted.norbital_activity !== 'act_1'
	) {
		return false;
	}
	if (extracted.attendee_emails.length !== 1) return false;

	const singleOnly = extractCalendarEvent({
		attendees: [
			{
				email: 'Bob@Acme.Example',
				self: attendeeStatus === 'self',
				responseStatus: attendeeStatus === 'declined' ? 'declined' : 'accepted'
			}
		]
	});
	if (attendeeStatus === 'accepted' && singleOnly.attendee_emails.length !== 1) return false;
	if (attendeeStatus !== 'accepted' && singleOnly.attendee_emails.length !== 0) return false;

	const emails = participantEmails({
		organizer_email: 'boss@acme.example',
		attendee_emails: ['boss@acme.example', 'alice@acme.example']
	});
	if (emails.length !== 2) return false;

	const before = { subject: 'Kickoff', location: 'Room A' };
	const changed =
		editField === 'none'
			? syncedChange({}, before)
			: editField === 'subject_same'
				? syncedChange({ subject: 'Kickoff' }, before)
				: editField === 'subject_changed'
					? syncedChange({ subject: 'Kickoff v2' }, before)
					: syncedChange({ location: 'Room A' }, before);
	return editField === 'subject_changed' ? changed : !changed;
}
