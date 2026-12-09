import { automation } from '@norbital-ai/fuselage';

/**
 * Re-matches the imported appointments a contact change can file differently (queued by the contacts effects with
 * the addresses added, changed or moved to another company): only the entries one of them attends or organises.
 */
export default automation({
	description: 'Matches already imported calendar appointments after client contacts change.',
	input: { emails: { kind: 'text', many: true } },
	policies: ['calendar_activities'],
	concurrency: { max: 1 },
	run: function* ({ emails }, ctx) {
		// Google keeps an address as it was typed: the contact's own spelling and its lower case
		const addresses = [...new Set(emails.flatMap((email) => [email, email.toLowerCase()]))];
		yield* ctx.query(
			{
				calendar_entries: {
					where: {
						or: addresses.flatMap((email) => [
							{ source_event: { contains: { attendees: [{ email }] } } },
							{ source_event: { contains: { organizer: { email } } } }
						])
					},
					fields: ['id'],
					limit: 50
				}
			},
			function* (rows) {
				if (rows.length > 0)
					yield* ctx.schedule('sync_calendar_activities', {
						ids: rows.map((entry) => entry.id)
					});
			}
		);
	}
});
