import { model, msg, sha256_hex, type Notice } from '@norbital-ai/fuselage';
import * as Effect from 'effect/Effect';

export default model('suspicious_activity_logs', {
	description: 'models.suspicious_activity_logs.description',
	icon: 'lucide:shield-alert',
	record_label: 'record.reason',
	fields: {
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
		evidence_id: { kind: 'ref', to: 'photo_evidence', optional: true, on_delete: 'set_null' },
		resolved_by: { kind: 'ref', to: 'sys_user', optional: true, on_delete: 'set_null' },
		source_key: { kind: 'text', hidden: true },
		origin: { kind: 'enum', values: ['automation', 'human'], default: 'human' },
		status: {
			kind: 'state',
			initial: 'open',
			states: {
				open: { to: ['resolved'] },
				resolved: { stamp: 'resolved_at' }
			}
		},
		reason: { kind: 'text' },
		resolution: { kind: 'text', optional: true },
		resolved_at: { kind: 'instant', optional: true }
	},
	constraints: {
		source_key: { unique: ['source_key'] },
		resolved_sealed: {
			locked: { status: { eq: 'resolved' } },
			message: 'errors.finding_resolved'
		},
		resolution_state: {
			check: {
				or: [
					{
						status: { eq: 'open' },
						resolution: { is_null: true },
						resolved_at: { is_null: true },
						resolved_by: { is_null: true }
					},
					{
						status: { eq: 'resolved' },
						resolution: { is_null: false },
						resolved_at: { is_null: false }
					}
				]
			},
			message: 'errors.finding_resolution_incomplete'
		},
		origin_review: {
			check: {
				or: [
					{ origin: { eq: 'automation' }, review_id: { is_null: false } },
					{ origin: { eq: 'human' }, review_id: { is_null: true } }
				]
			},
			message: 'errors.finding_review_required'
		}
	},
	indexes: {
		status: { on: ['status'] },
		resolved_at: { on: ['resolved_at'] },
		search: { text: ['reason', 'resolution'] }
	},
	queries: {
		default: {
			fields: 'all',
			job_assignment_id: { fields: ['title'] },
			evidence_id: { fields: ['source'] },
			review_id: { fields: ['reason', 'model', 'reviewed_at'] },
			resolved_by: { fields: ['name'] }
		},
		row: { fields: 'all' }
	},
	create: {
		fields: { exclude: ['resolved_by', 'source_key', 'resolution', 'resolved_at', 'status'] },
		transform: function* (changes, ctx) {
			const rows = changes.map(({ set }) => set);
			const reviewIds = [
				...new Set(rows.flatMap((row) => (row.review_id == null ? [] : [row.review_id])))
			];
			const evidenceIds = [
				...new Set(rows.flatMap((row) => (row.evidence_id == null ? [] : [row.evidence_id])))
			];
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
				evidence.rows.map((p) => [String(p.id), String(p.job_assignment_id)])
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
				if (origin === 'automation' && input.review_id == null)
					return yield* ctx.refuse('errors.finding_review_required', { row });
				if (origin === 'human' && input.review_id != null)
					return yield* ctx.refuse('errors.finding_human_review', { row });
				if (input.review_id != null && reviewJob.get(String(input.review_id)) !== job)
					return yield* ctx.refuse('errors.finding_review_elsewhere', { row });
				if (input.evidence_id != null && evidenceJob.get(String(input.evidence_id)) !== job)
					return yield* ctx.refuse('errors.finding_evidence_elsewhere', { row });
				const source_key =
					origin === 'automation'
						? `automation:${job}:${input.review_id}`
						: `human:${job}:${sha256_hex(
								JSON.stringify({ reason: reason.trim(), evidence_id: input.evidence_id ?? null })
							)}`;
				out.push({ ...input, origin, source_key });
			}
			return out;
		},
		effect: function* (changes, ctx) {
			const logs = changes.map(({ after }) => after);
			const jobs = yield* ctx.query.job_assignments({
				name: 'row',
				where: { id: { in: logs.map((log) => log.job_assignment_id) } }
			});
			const titleOf = new Map(jobs.rows.map((job) => [job.id, job.title]));
			yield* ctx.notify(
				logs.map((log): Notice<'field_ops_controller'> => {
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
						to: [{ policy: 'field_ops_controller' }],
						link: { model: 'suspicious_activity_logs', id: log.id },
						once: `suspicion-raised:${log.id}`
					};
				})
			);
		}
	},
	update: {
		fields: ['status', 'resolution', 'resolved_by'],
		transform: function* (changes, ctx) {
			for (const [row, { set }] of changes.entries()) {
				if (
					set.status !== 'resolved' ||
					(set.resolution ?? '').trim() === '' ||
					set.resolved_by == null
				)
					return yield* ctx.refuse('errors.finding_resolution_incomplete', { row });
			}
			return changes.map(({ set }) => set);
		}
	}
});
