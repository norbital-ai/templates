import { policy } from '@norbital-ai/fuselage';

const OWN = { assignee_user_id: { eq: { var: 'actor.id' } } } as const;
const OWN_JOB = { job_assignment_id: { is: OWN } } as const;

export default policy({
	audience: 'member',
	description:
		'Self-scoped access to assigned work, with narrowly fielded mutations and linked evidence.',
	grants: {
		sites: {
			queries: {
				contractor: {
					where: { job_assignments: { some: OWN } },
					job_assignments: { where: OWN }
				}
			}
		},
		job_assignments: {
			queries: { contractor: { where: OWN } },
			update: {
				fields: ['status', 'amount_charged', 'location', 'location_address', 'summary'],
				moves: { status: ['pending->completed', 'completed->pending'] },
				where: OWN,
				refuse: 'errors.job_not_yours',
				// a completed job's charge is settled: changing it takes reopening the job, which a controller sees
				verdict: function* (changes, ctx) {
					const row = changes.findIndex(
						({ before, after }) =>
							before.status === 'completed' &&
							after.status === 'completed' &&
							after.amount_charged !== before.amount_charged
					);
					if (row >= 0) {
						return yield* ctx.refuse('errors.completed_amount_locked', {
							field: 'amount_charged',
							row
						});
					}
					return ctx.allow();
				}
			}
		},
		photo_evidence: {
			queries: { contractor: { where: OWN_JOB } },
			// a photo is evidence for the review: filed only against a job they hold
			create: {
				fields: ['job_assignment_id', 'photo'],
				where: OWN_JOB,
				refuse: 'errors.job_not_yours'
			}
		},
		// messages are filed by the WhatsApp envoy, never typed by a contractor
		communication_logs: { queries: { contractor: { where: OWN_JOB } } }
	}
});
