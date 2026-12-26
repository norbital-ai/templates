import { automation } from '@norbital-ai/fuselage';

/** Re-matches the imported appointments these addresses attend, after a contact's email or company changed. */
export default automation({
	description: 'automations.replay_calendar_activities.description',
	input: { emails: { kind: 'text', many: true } },
	policies: ['calendar_activities'],
	concurrency: { max: 1 },
	run: function* ({ emails }, ctx) {
		const addresses = [
			...new Set(emails.map((email) => email.trim().toLowerCase()).filter((e) => e !== ''))
		];
		if (addresses.length === 0) return;
		yield* ctx.query.calendar_entries(
			{
				name: 'event',
				where: {
					or: [
						{ organizer_email: { in: addresses } },
						...addresses.map((email) => ({ attendee_emails: { has: email } }))
					]
				},
				limit: 50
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
