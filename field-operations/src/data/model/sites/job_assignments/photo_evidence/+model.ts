import { model } from '@norbital-ai/fuselage';
import { photoSourceKey, uninspectedPhotoFacts } from '../../../../../lib/photo-integrity.js';
const PROBE = { vector: { kind: 'number', many: true } } as const;
type PhotoInspectionState = 'pending' | 'inspected_without_scene' | 'inspected' | 'failed';
const inspectionState = (row: {
	readonly sha256: string;
	readonly inspection_failed_at: unknown;
	readonly scene_embedding: unknown;
}): PhotoInspectionState => {
	if (row.inspection_failed_at != null) return 'failed';
	if (row.sha256 === '') return 'pending';
	return row.scene_embedding == null ? 'inspected_without_scene' : 'inspected';
};
/**
 * One photo filed against one job assignment, with its integrity facts. A photo is born
 * uninspected (`sha256` empty, a zero `perceptual_embedding`); the suspicion review fills the facts from
 * `ctx.files.image`, or, when the host cannot read it, records the failure and judges the rest. Flags and similarity
 * are evidence for a judgement, never a verdict.
 *
 * A photo created here directly is a workspace upload: `source` is no create column. A message photo arrives through its
 * assignment's update, whose `job_assignments.photo_evidence` layer states the message `source`. Provenance (the file, the
 * parent, the source and its key) never changes; the facts may. The indexes read the vectors the review writes (image facts need the host).
 */
export default model('photo_evidence', {
	description:
		'One explicitly selected photo and its deterministic integrity facts, linked to one job assignment. Flags and similarity are evidence for a later AI or human judgement, never suspicion by themselves.',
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
		sha256: { kind: 'text', hidden: true },
		/** Set when the host refuses to read the photo: a failed photo is never re-inspected or waited for. */
		inspection_failed_at: { kind: 'instant', optional: true, hidden: true },
		/** The host's bounded refusal reason, kept beside the marker. */
		inspection_failure_reason: { kind: 'text', optional: true, hidden: true },
		/** When a run took the photo's one inspection: runs that read it pending meanwhile leave it to that run. */
		inspection_claimed_at: { kind: 'instant', optional: true, hidden: true },
		/** Meta PDQ as a 256-dim 0/1 vector: L2 distance is √Hamming. */
		perceptual_embedding: { kind: 'vector', dim: 256, metric: 'l2', hidden: true },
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
			]
		},
		/** Photos under other assignments this one duplicates. */
		matched_evidence_ids: { kind: 'text', many: true, hidden: true }
	},
	constraints: { source_key: { unique: ['source_key'] } },
	indexes: {
		pdq: {
			description: 'Photos nearest a PDQ vector: near-duplicates of the same pixels.',
			dim: 256,
			metric: 'l2',
			vector: 'perceptual_embedding',
			input: PROBE,
			probe: (input) => ({ vector: input.vector })
		},
		scene: {
			description:
				'Photos nearest a scene embedding: the same place photographed again, cropped or re-shot.',
			dim: 256,
			metric: 'cosine',
			vector: 'scene_embedding',
			input: PROBE,
			probe: (input) => ({ vector: input.vector })
		}
	},
	outputs: {
		default: {
			fields: 'all',
			/**
			 * The job a photo was filed against: its title (the review panel's other-assignment photos) and its site (a
			 * `where` hop through this layer, e.g. the site handover).
			 */
			job_assignment_id: { fields: ['title', 'site_id'] }
		},
		/** A contractor's view of their photos: the picture and where it came from, never its forensic facts. */
		contractor: { fields: ['job_assignment_id', 'photo', 'source'] }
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
				return {
					...row,
					source,
					source_key: photoSourceKey(source, String(row.photo.id)),
					...uninspectedPhotoFacts()
				};
			});
		},
		// a filed photo is born uninspected: the sweep fills its facts (the filer may start it, `capabilities.automations`)
		effect: function* (_changes, ctx) {
			yield* ctx.schedule('inspect_photo_evidence', {}, { key: 'inspect_photo_evidence' });
		}
	},
	update: {
		fields: [
			'sha256',
			'inspection_failed_at',
			'inspection_failure_reason',
			'inspection_claimed_at',
			'perceptual_embedding',
			'scene_embedding',
			'flags',
			'matched_evidence_ids'
		],
		transform: function* (changes, ctx) {
			for (const [row, { before, after, set }] of changes.entries()) {
				const state = inspectionState(before);
				if (state === 'failed' || state === 'inspected')
					return yield* ctx.refuse('errors.photo_already_inspected', { row });
				const keys = Object.keys(set);
				if (state === 'inspected_without_scene') {
					if (
						keys.length === 0 ||
						keys.some((key) => key !== 'scene_embedding') ||
						set.scene_embedding == null
					)
						return yield* ctx.refuse('errors.photo_already_inspected', { row });
					continue;
				}
				const failing =
					set.inspection_failed_at !== undefined || set.inspection_failure_reason !== undefined;
				const completing = set.sha256 !== undefined && set.sha256 !== '';
				const claiming =
					keys.length === 1 &&
					keys[0] === 'inspection_claimed_at' &&
					set.inspection_claimed_at != null;
				if (claiming) continue;
				if (failing && completing)
					return yield* ctx.refuse('errors.photo_inspection_state_invalid', { row });
				if (failing) {
					const hasReason = (after.inspection_failure_reason ?? '').trim() !== '';
					if (
						after.inspection_failed_at == null ||
						!hasReason ||
						after.sha256 !== '' ||
						set.perceptual_embedding !== undefined ||
						set.scene_embedding !== undefined ||
						set.flags !== undefined ||
						set.matched_evidence_ids !== undefined
					)
						return yield* ctx.refuse('errors.photo_inspection_failure_incomplete', { row });
					continue;
				}
				if (completing) {
					if (after.inspection_failed_at != null || after.inspection_failure_reason != null)
						return yield* ctx.refuse('errors.photo_inspection_state_invalid', { row });
					continue;
				}
				return yield* ctx.refuse('errors.photo_inspection_state_invalid', { row });
			}
			return changes.map(({ set }) => set);
		}
	},
	delete: {}
});
