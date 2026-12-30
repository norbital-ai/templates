import { policy } from '@norbital-ai/fuselage';

const JOB_FIELDS = [
	'site_id',
	'title',
	'nature',
	'scheduled_for',
	'description',
	'assignee_contact',
	'assignee_user_id',
	'dispatched_at',
	'status',
	'amount_charged',
	'location',
	'location_address',
	'summary'
] as const;

export default policy({
	audience: 'member',
	description:
		'Controller access to dispatch records, private review records, and immutable communication or AI audit ledgers.',
	grants: {
		sites: { crud: true },
		job_assignments: {
			crud: true,
			update: {
				fields: JOB_FIELDS,
				moves: 'all',
				photo_evidence: { fields: ['photo', 'source'] },
				communication_logs: { fields: ['message', 'sent_at', 'sender', 'source_message_id'] }
			}
		},
		suspicious_activity_logs: { read: true, create: {} },
		photo_evidence: { crud: true },
		communication_logs: { read: true, create: {} },
		suspicion_reviews: { read: true },
		sys_user: { read: true }
	}
});
