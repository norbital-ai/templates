import { policy } from '@norbital-ai/fuselage';

/** A job somebody holds. Everyone in the chat reads the answer, so a job still to be dispatched stays with controllers. */
const DISPATCHED = { assignee_user_id: { is_null: false } } as const;

/**
 * The WhatsApp envoy in a group, where it speaks for no one member: the jobs handed to contractors and their sites,
 * without what was charged, who was asked before a contractor was linked, or what a review found.
 */
export default policy({
	audience: 'system',
	description:
		'For a WhatsApp envoy in groups: reads every job that has a contractor and its site, without charges or findings, completes them and files the photos and messages sent about them.',
	grants: {
		job_assignments: {
			queries: { group: { where: DISPATCHED } },
			update: {
				fields: ['status', 'summary'],
				moves: { status: ['pending->completed'] },
				where: DISPATCHED,
				photo_evidence: { fields: ['photo', 'source'] },
				communication_logs: { fields: ['message', 'sent_at', 'sender', 'source_message_id'] }
			}
		},
		sites: {
			queries: {
				contractor: {
					where: { job_assignments: { some: DISPATCHED } },
					job_assignments: { where: DISPATCHED }
				}
			}
		},
		sys_user: { queries: { directory: {} } }
	}
});
