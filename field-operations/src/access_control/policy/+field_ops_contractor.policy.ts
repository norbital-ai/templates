import { policy } from '@norbital-ai/fuselage';
/** Their own assignments: the one model where the member appears as a column. */
const OWN = { assignee_user_id: { eq: { var: 'actor.id' } } } as const;
const OWN_JOB = { job_assignment_id: { is: OWN } } as const;
/**
 * The contractor: the jobs they were assigned and nothing else. Everything is scoped through the assignment's
 * `assignee_user_id`; they read each model's `contractor` output (processing and provenance fields stay private) and
 * file photos only against their own jobs.
 */
export default policy({
	description:
		'Self-scoped access to assigned work, with narrowly fielded mutations and linked evidence.',
	capabilities: { apps: ['field_ops_contractor'] },
	grants: {
		sites: {
			outputs: {
				contractor: {
					where: { job_assignments: { some: OWN } },
					// a site's other jobs are not theirs
					job_assignments: { where: OWN }
				}
			}
		},
		job_assignments: {
			outputs: { contractor: { where: OWN } },
			update: {
				fields: [
					'status',
					'completed_at',
					'amount_charged',
					'location',
					'location_address',
					'summary'
				],
				where: OWN,
				refuse: 'errors.job_not_yours'
			}
		},
		photo_evidence: {
			outputs: { contractor: { where: OWN_JOB } },
			// a photo is evidence for the review: filed only against a job they hold
			create: {
				fields: ['job_assignment_id', 'photo'],
				where: OWN_JOB,
				refuse: 'errors.job_not_yours'
			}
		},
		// messages are filed by the WhatsApp envoy, never typed by a contractor
		communication_logs: { outputs: { contractor: { where: OWN_JOB } } }
	}
});
