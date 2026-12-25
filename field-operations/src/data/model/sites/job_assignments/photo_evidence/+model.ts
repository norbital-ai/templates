import { model } from '@norbital-ai/fuselage';
import { photoSourceKey } from '../../../../../lib/photo-integrity.js';
const PROBE = { vector: { kind: 'number', many: true } } as const;
const UNINSPECTED = { inspection: { in: ['pending', 'claimed'] } } as const;
/**
 * One photo filed against one job assignment, with its integrity facts. A photo is born `pending`; the suspicion review
 * claims it, then fills the facts from `ctx.files.image` (`inspected`) or, when the host cannot read it, records the
 * failure and judges the rest (`failed`). Each state carries exactly its facts (the `inspection_facts` check). Flags and
 * similarity are evidence for a judgement, never a verdict.
 *
 * A photo created here directly is a workspace upload: `source` is no create column. A message photo arrives through its
 * assignment's update, whose `job_assignments.photo_evidence` layer states the message `source`. Provenance (the file, the
 * parent, the source and its key) never changes; the facts are written once, by the move out of `claimed`, and an
 * inspected photo without a scene (a seeded one, or an embedding that failed) takes only its scene. The indexes read the
 * vectors the review writes (image facts need the host).
 */
export default model('photo_evidence', {
	description: 'models.photo_evidence.description',
	icon: 'lucide:scan-search',
	record_label:
		"record.source.kind == 'workspace_upload' ? 'Workspace upload' : (has(record.source.sent_at) ? record.source.sent_at : 'Message photo')",
	fields: {
		job_assignment_id: {
			kind: 'ref',
			to: 'job_assignments',
			inverse: 'photo_evidence',
			optional: true
		},
		photo: {
			kind: 'file',
			accept: ['image/jpeg', 'image/png', 'image/heic', 'image/heif', 'application/octet-stream'],
			max: '20MiB'
		},
		/** A message attachment is the same photo however often it is redelivered; an upload is its file. */
		source_key: { kind: 'text', hidden: true },
		source: { kind: 'custom', of: 'photo_source' },
		/** Where the photo's inspection got to; the review moves it, nobody else. */
		inspection: {
			kind: 'state',
			initial: 'pending',
			states: {
				pending: { to: ['claimed'] },
				/** A run took the photo's one inspection: runs that read it meanwhile leave it to that run. */
				claimed: { to: ['inspected', 'failed'], stamp: 'inspection_claimed_at' },
				inspected: {},
				/** The host refused to read the photo: it is never re-inspected or waited for. */
				failed: { stamp: 'inspection_failed_at' }
			},
			hidden: true
		},
		/** When the photo was last claimed: a claim held past its lease is taken over. */
		inspection_claimed_at: { kind: 'instant', optional: true, hidden: true },
		inspection_failed_at: { kind: 'instant', optional: true, hidden: true },
		/** The host's bounded refusal reason, kept beside the failure. */
		inspection_failure_reason: { kind: 'text', optional: true, hidden: true },
		sha256: { kind: 'text', optional: true, hidden: true },
		/** Meta PDQ as a 256-dim 0/1 vector: L2 distance is √Hamming. */
		perceptual_embedding: { kind: 'vector', dim: 256, metric: 'l2', optional: true, hidden: true },
		/** The scene (`ctx.ai.embed` of the photo), for cross-assignment reuse the pixel hash cannot see (crops, re-photographs). */
		scene_embedding: { kind: 'vector', dim: 256, metric: 'cosine', optional: true, hidden: true },
		flags: {
			kind: 'enum',
			many: true,
			values: [
				'exact_duplicate',
				'visual_duplicate',
				'metadata_anomaly',
				'edited_metadata',
				'low_quality',
				'missing_geolocation',
				'location_mismatch'
			],
			default: []
		},
		/** Photos under other assignments this one duplicates. */
		matched_evidence_ids: { kind: 'text', many: true, default: [], hidden: true }
	},
	constraints: {
		source_key: { unique: ['source_key'] },
		/** Facts exist exactly when inspected; a failure exactly when failed. */
		inspection_facts: {
			check: {
				or: [
					{
						...UNINSPECTED,
						sha256: { is_null: true },
						perceptual_embedding: { is_null: true },
						scene_embedding: { is_null: true },
						inspection_failure_reason: { is_null: true }
					},
					{
						inspection: { eq: 'inspected' },
						sha256: { is_null: false },
						perceptual_embedding: { is_null: false },
						inspection_failure_reason: { is_null: true }
					},
					{
						inspection: { eq: 'failed' },
						sha256: { is_null: true },
						perceptual_embedding: { is_null: true },
						scene_embedding: { is_null: true },
						inspection_failure_reason: { is_null: false }
					}
				]
			},
			message: 'errors.photo_inspection_state_invalid'
		}
	},
	indexes: {
		pdq: {
			description: 'models.photo_evidence.indexes.pdq.description',
			dim: 256,
			metric: 'l2',
			vector: 'perceptual_embedding',
			input: PROBE,
			probe: (input) => ({ vector: input.vector })
		},
		scene: {
			description: 'models.photo_evidence.indexes.scene.description',
			dim: 256,
			metric: 'cosine',
			vector: 'scene_embedding',
			input: PROBE,
			probe: (input) => ({ vector: input.vector })
		}
	},
	queries: {
		default: {
			fields: 'all',
			/**
			 * The job a photo was filed against: its title (the review panel's other-assignment photos) and its site (a
			 * `where` hop through this layer, e.g. the site handover; the inspection's capture-point check reads its location).
			 */
			job_assignment_id: { fields: ['title', 'site_id'], site_id: { fields: ['location'] } }
		},
		row: { fields: 'all' },
		/** What an inspection or a review compares a photo by: it waits on AI for minutes, and an edit of anything here meanwhile stops its write. */
		facts: {
			fields: [
				'job_assignment_id',
				'photo',
				'created_at',
				'inspection',
				'sha256',
				'perceptual_embedding',
				'scene_embedding',
				'flags',
				'matched_evidence_ids'
			]
		},
		/** A photo, where it came from and what its inspection found, without the vectors it is matched by. */
		evidence: {
			fields: [
				'job_assignment_id',
				'photo',
				'source',
				'created_at',
				'sha256',
				'flags',
				'inspection',
				'inspection_failure_reason'
			]
		},
		/** A photo shown beside the one it matches, with the job it was filed against. */
		matched: { fields: ['photo', 'flags'], job_assignment_id: { fields: ['title'] } },
		/** A contractor's view of their photos: the picture, when it was filed and where it came from, never its forensic facts. */
		contractor: { fields: ['job_assignment_id', 'photo', 'source', 'created_at'] }
	},
	create: {
		fields: ['job_assignment_id', 'photo'],
		transform: function* (changes, ctx) {
			const rows = changes.map(({ set }) => set);
			const orphan = rows.findIndex((row) => row.job_assignment_id == null);
			if (orphan >= 0)
				return yield* ctx.refuse('errors.photo_needs_assignment', {
					row: orphan
				});
			return rows.map((row) => {
				const source = row.source ?? ({ kind: 'workspace_upload' } as const);
				return { ...row, source, source_key: photoSourceKey(source, String(row.photo.id)) };
			});
		},
		// a filed photo is born pending: the sweep fills its facts (the filer may start it, `capabilities.automations`)
		effect: function* (_changes, ctx) {
			yield* ctx.schedule('inspect_photo_evidence', {}, { key: 'inspect_photo_evidence' });
		}
	},
	update: {
		fields: { exclude: ['job_assignment_id', 'photo', 'source_key', 'source'] },
		// a pending photo is only claimed; a claimed one is reclaimed or settled with its facts; an inspected one takes
		// only a missing scene; a failed one nothing
		transform: function* (changes, ctx) {
			const rewrite = changes.findIndex(({ before, set }) => {
				const keys = Object.keys(set);
				switch (before.inspection) {
					case 'pending':
						return keys.some((key) => key !== 'inspection');
					case 'claimed':
						return (
							set.inspection === undefined && keys.some((key) => key !== 'inspection_claimed_at')
						);
					case 'inspected':
						return before.scene_embedding != null || keys.some((key) => key !== 'scene_embedding');
					case 'failed':
						return true;
				}
			});
			if (rewrite >= 0)
				return yield* ctx.refuse('errors.photo_already_inspected', { row: rewrite });
			return changes.map(({ set }) => set);
		}
	},
	delete: {}
});
