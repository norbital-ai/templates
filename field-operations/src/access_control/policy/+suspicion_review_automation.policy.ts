import { policy, type Id, type WorkspaceQuery } from '@norbital-ai/fuselage';
import * as Effect from 'effect/Effect';
const UNCHECKED = { suspicion_checked_at: { is_null: true } } as const;
const UNCHECKED_JOB = { job_assignment_id: { is: UNCHECKED } } as const;
/** Whether every named assignment is still unchecked (one read for the whole batch). */
const unchecked = Effect.fnUntraced(function* (
	db: Pick<WorkspaceQuery, 'query'>,
	ids: readonly Id<'job_assignments'>[]
) {
	const wanted = [...new Set(ids)];
	const { job_assignments } = yield* db.query({
		job_assignments: { where: { id: { in: wanted }, ...UNCHECKED }, fields: ['id'] }
	});
	return job_assignments.rows.length === wanted.length;
});
/**
 * The review run's authority. It inspects any photo still awaiting facts (so it reads every assignment, site
 * and photo), and judges only unchecked assignments: the private ledgers and messages it reads and appends
 * are scoped to those. Each write is one transition: a photo's inspection (claimed, then inspected or failed) or its
 * missing scene, and an unchecked job's stamp once.
 */
export default policy({
	description:
		'Inspects filed photos awaiting facts, reviews unchecked assignments, appends immutable suspicion evidence, and marks a completed review checked.',
	grants: {
		job_assignments: {
			read: true,
			update: {
				fields: ['suspicion_checked_at'],
				verdict: function* (changes, ctx) {
					const twice = changes.findIndex(
						({ before, set }) =>
							before.suspicion_checked_at !== null || set.suspicion_checked_at == null
					);
					return twice < 0
						? ctx.allow()
						: yield* ctx.refuse('errors.assignment_stamped_once', {
								row: twice
							});
				}
			}
		},
		sites: { read: true },
		photo_evidence: {
			read: true,
			update: {
				// a photo awaiting inspection, or an inspected one (seeded, bank-loaded) still without a scene
				where: {
					or: [
						{ inspection: { in: ['pending', 'claimed'] } },
						{ inspection: { eq: 'inspected' }, scene_embedding: { is_null: true } }
					]
				},
				refuse: 'errors.photo_already_inspected',
				moves: 'all'
			}
		},
		communication_logs: { read: { where: UNCHECKED_JOB } },
		suspicious_activity_logs: {
			read: { where: UNCHECKED_JOB },
			create: {
				verdict: function* (changes, ctx) {
					const rows = changes.map(({ set }) => set);
					const human = rows.findIndex((row) => row.origin !== 'automation');
					if (human >= 0)
						return yield* ctx.refuse('errors.review_automated_only', {
							row: human,
							field: 'origin'
						});
					return (yield* unchecked(
						ctx,
						rows.map((row) => row.job_assignment_id)
					))
						? ctx.allow()
						: yield* ctx.refuse('errors.assignment_already_judged', {
								field: 'job_assignment_id'
							});
				}
			}
		},
		suspicion_reviews: {
			read: { where: UNCHECKED_JOB },
			create: {
				where: UNCHECKED_JOB,
				refuse: 'errors.assignment_already_reviewed'
			}
		}
	}
});
