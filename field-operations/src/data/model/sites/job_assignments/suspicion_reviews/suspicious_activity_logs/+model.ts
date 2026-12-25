import { Effect } from 'effect';
import { model, msg, sha256_hex } from '@norbital-ai/fuselage';
import { SUSPICION_BASIS } from '../../../../../../lib/basis.js';
/**
 * A suspicion judgement against one assignment. It is created open, by the review automation or an authorised person,
 * with an immutable basis; it is closed once, by `resolve`, with all three resolution fields together, and that sentence
 * is the record. The judgement is outside the update columns, so it cannot be rewritten.
 */
export default model('suspicious_activity_logs', {
	description: 'models.suspicious_activity_logs.description',
	icon: 'lucide:shield-alert',
	record_label: 'record.reason',
	fields: {
		/** A job's findings read as its `suspicion_logs` ("jobs with a suspicion log" filters on it). */
		job_assignment_id: {
			kind: 'ref',
			to: 'job_assignments',
			inverse: 'suspicion_logs'
		},
		review_id: {
			kind: 'ref',
			to: 'suspicion_reviews',
			inverse: 'suspicious_activity_logs',
			optional: true
		},
		/** The cited photo is a pointer into the evidence, never a hold on it: deleting the photo clears the citation. */
		evidence_id: { kind: 'ref', to: 'photo_evidence', optional: true, on_delete: 'set_null' },
		resolved_by: { kind: 'ref', to: 'sys_user', optional: true, on_delete: 'set_null' },
		/** `<origin>:<assignment>:<sha256(basis)>`, derived: one log per judged basis. */
		source_key: { kind: 'text', hidden: true },
		origin: { kind: 'enum', values: ['automation', 'human'], default: 'human' },
		/** The facts the judgement was made on; a human judgement's is composed from its reason. */
		basis: { kind: 'json', shape: SUSPICION_BASIS, optional: true },
		reason: { kind: 'text' },
		resolution: { kind: 'text', optional: true },
		resolved_at: { kind: 'instant', optional: true }
	},
	constraints: { source_key: { unique: ['source_key'] } },
	indexes: {
		resolved_at: { on: ['resolved_at'] },
		search: { text: ['reason', 'resolution'] }
	},
	queries: {
		default: {
			fields: 'all',
			job_assignment_id: { fields: ['title'] },
			evidence_id: { fields: ['source'] }
		},
		row: { fields: 'all' }
	},
	create: {
		fields: { exclude: ['resolved_by', 'source_key', 'resolution', 'resolved_at'] },
		transform: function* (changes, ctx) {
			const rows = changes.map(({ set }) => set);
			const reviewIds = [
				...new Set(rows.flatMap((row) => (row.review_id == null ? [] : [row.review_id])))
			];
			const evidenceIds = [
				...new Set(rows.flatMap((row) => (row.evidence_id == null ? [] : [row.evidence_id])))
			];
			// one read: the cited reviews and photos
			const { suspicion_reviews: reviews, photo_evidence: evidence } = yield* Effect.all(
				{
					suspicion_reviews: ctx.query.suspicion_reviews({
						name: 'row',
						where: { id: { in: reviewIds } }
					}),
					photo_evidence: ctx.query.photo_evidence({
						name: 'evidence',
						where: { id: { in: evidenceIds } }
					})
				},
				{ concurrency: 'unbounded' }
			);
			const reviewJob = new Map(
				reviews.rows.map((r) => [String(r.id), String(r.job_assignment_id)])
			);
			const evidenceJob = new Map(
				evidence.rows.map((p) => [
					String(p.id),
					p.job_assignment_id == null ? undefined : String(p.job_assignment_id)
				])
			);
			const out: (typeof rows)[number][] = [];
			for (const [row, input] of rows.entries()) {
				const reason = input.reason;
				if (reason.trim() === '')
					return yield* ctx.refuse('errors.finding_reason_empty', {
						field: 'reason',
						row
					});
				const origin = input.origin ?? 'human';
				const job = String(input.job_assignment_id);
				const given = input.basis;
				if (origin === 'automation' && given?.kind !== 'review')
					return yield* ctx.refuse('errors.finding_basis_required', { row });
				if (origin === 'automation' && input.review_id == null)
					return yield* ctx.refuse('errors.finding_review_required', { row });
				if (origin === 'human' && input.review_id != null)
					return yield* ctx.refuse('errors.finding_human_review', { row });
				if (input.review_id != null && reviewJob.get(String(input.review_id)) !== job)
					return yield* ctx.refuse('errors.finding_review_elsewhere', { row });
				if (input.evidence_id != null && evidenceJob.get(String(input.evidence_id)) !== job)
					return yield* ctx.refuse('errors.finding_evidence_elsewhere', {
						row
					});
				const basis = given ?? {
					kind: 'human_judgement' as const,
					reason,
					evidence_id: input.evidence_id ?? null
				};
				const digest = sha256_hex(JSON.stringify(basis));
				out.push({ ...input, origin, basis, source_key: `${origin}:${job}:${digest}` });
			}
			return out;
		},
		/** A new judgement needs a controller's resolution: every controller hears of it in the app. */
		effect: function* (changes, ctx) {
			const logs = changes.map(({ after }) => after);
			const jobs = yield* ctx.query.job_assignments({
				name: 'row',
				where: { id: { in: logs.map((log) => log.job_assignment_id) } }
			});
			const titleOf = new Map(jobs.rows.map((job) => [job.id, job.title]));
			yield* ctx.notify(
				logs.map((log) => {
					const jobTitle = titleOf.get(log.job_assignment_id);
					return {
						title: 'notifications.suspicion_raised.title',
						description:
							jobTitle === undefined
								? msg('notifications.suspicion_raised.description_unnamed', {
										reason: log.reason
									})
								: msg('notifications.suspicion_raised.description', {
										job: jobTitle,
										reason: log.reason
									}),
						to: [{ policy: 'field_ops_controller' }]
					};
				})
			);
		}
	},
	update: {
		fields: ['resolution', 'resolved_at', 'resolved_by'],
		transform: function* (changes, ctx) {
			for (const [row, { before, set }] of changes.entries()) {
				if (before.resolved_at != null)
					return yield* ctx.refuse('errors.finding_resolved', { row });
				if (
					(set.resolution ?? '').trim() === '' ||
					set.resolved_at == null ||
					set.resolved_by == null
				)
					return yield* ctx.refuse('errors.finding_resolution_incomplete', { row });
			}
			return changes.map(({ set }) => set);
		}
	}
});
