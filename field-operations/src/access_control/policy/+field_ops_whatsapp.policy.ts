import { policy } from '@norbital-ai/fuselage';

const OWN = { assignee_user_id: { eq: { var: 'actor.id' } } } as const;

/**
 * The WhatsApp envoy in a direct message: the sender's own jobs and their sites. The sender's own policies join it, so
 * a controller reaches every job. `actor.id` names nobody in a group, so a group takes `field_ops_whatsapp_group`.
 */
export default policy({
	audience: 'member',
	description:
		'For a WhatsApp envoy in direct messages: reads the jobs assigned to the sender and their sites, completes them and files the photos and messages sent about them.',
	grants: {
		job_assignments: {
			queries: { contractor: { where: OWN } },
			update: {
				fields: ['status', 'summary'],
				moves: { status: ['pending->completed'] },
				where: OWN,
				refuse: 'errors.job_not_yours',
				photo_evidence: { fields: ['photo', 'source'] },
				communication_logs: { fields: ['message', 'sent_at', 'sender', 'source_message_id'] }
			}
		},
		sites: {
			queries: {
				contractor: {
					where: { job_assignments: { some: OWN } },
					job_assignments: { where: OWN }
				}
			}
		},
		sys_user: { queries: { directory: {} } }
	}
});
