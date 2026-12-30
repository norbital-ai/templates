import { policy } from '@norbital-ai/fuselage';

export default policy({
	audience: 'system',
	description:
		'The WhatsApp envoy may read every site and job assignment and update any one: its status and summary, the photos sent and the messages they came in.',
	grants: {
		job_assignments: {
			read: true,
			update: {
				fields: ['status', 'summary'],
				moves: { status: ['pending->completed'] },
				photo_evidence: { fields: ['photo', 'source'] },
				communication_logs: { fields: ['message', 'sent_at', 'sender', 'source_message_id'] }
			}
		},
		sites: { read: true },
		communication_logs: { create: {} },
		sys_user: { queries: { directory: {} } }
	}
});
