import { model } from '@norbital-ai/fuselage';
import * as Effect from 'effect/Effect';
import { memberKeys } from '../../../../../service/dispatch/io.js';
import { senderMemberId } from '../../../../../service/dispatch/+service.js';
import { photoSourceKey } from '../../../../../service/photo_integrity/+service.js';

const PROBE = { vector: { kind: 'number', many: true } } as const;

export default model('photo_evidence', {
	description: 'models.photo_evidence.description',
	icon: 'lucide:scan-search',
	record_label:
		"record.source.kind == 'workspace_upload' ? 'Workspace upload' : (has(record.source.sent_at) ? record.source.sent_at : 'Message photo')",
	fields: {
		job_assignment_id: {
			kind: 'ref',
			to: 'job_assignments',
			inverse: 'photo_evidence'
		},
		photo: {
			kind: 'file',
			accept: ['image/jpeg', 'image/png', 'image/heic', 'image/heif', 'application/octet-stream'],
			max: '5MiB'
		},
		source_key: { kind: 'text', hidden: true },
		source: { kind: 'custom', of: 'photo_source' },
		sender_user_id: { kind: 'ref', to: 'sys_user', optional: true, on_delete: 'set_null' },
		inspection: {
			kind: 'state',
			initial: 'pending',
			states: {
				pending: { to: ['inspected', 'failed'] },
				inspected: {},
				failed: { stamp: 'inspection_failed_at' }
			},
			hidden: true
		},
		inspection_failed_at: { kind: 'instant', optional: true, hidden: true },
		inspection_failure_reason: { kind: 'text', optional: true, hidden: true },
		sha256: { kind: 'text', optional: true, hidden: true },
		perceptual_embedding: { kind: 'vector', dim: 256, metric: 'l2', optional: true, hidden: true },
		scene_embedding: { kind: 'vector', dim: 256, metric: 'cosine', optional: true, hidden: true },
		scene_attempts: { kind: 'int', default: 0, hidden: true },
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
		matched_evidence_ids: {
			kind: 'ref',
			to: 'photo_evidence',
			many: true,
			optional: true
		}
	},
	constraints: {
		source_key: { unique: ['source_key'] },
		inspection_facts: {
			check: {
				or: [
					{
						inspection: { eq: 'pending' },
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
			job_assignment_id: { fields: ['title', 'site_id'], site_id: { fields: ['location'] } },
			sender_user_id: { fields: ['name'] }
		},
		/** The photos an inspection takes up, and the place each should show. */
		uninspected: {
			fields: ['photo', 'inspection'],
			job_assignment_id: { fields: ['site_id'], site_id: { fields: ['location'] } }
		},
		/** The inspected photos whose scene is still to be placed, and how often it was tried. */
		unplaced: {
			fields: ['job_assignment_id', 'photo', 'inspection', 'scene_embedding', 'scene_attempts']
		},
		/** What an inspection or a review compares a photo by, with the job it was filed against. */
		facts: {
			fields: [
				'photo',
				'created_at',
				'inspection',
				'sha256',
				'perceptual_embedding',
				'scene_embedding',
				'flags',
				'matched_evidence_ids'
			],
			job_assignment_id: { fields: ['title'] }
		},
		/** A photo, who sent it and what its inspection found, without the vectors it is matched by. */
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
			],
			sender_user_id: { fields: ['name'] }
		},
		/** A photo shown beside the one it matches, with the job it was filed against. */
		matched: { fields: ['photo', 'flags'], job_assignment_id: { fields: ['title'] } },
		/** A contractor's view of their photos: the picture, when it was filed and who sent it, never its forensic facts. */
		contractor: {
			fields: ['job_assignment_id', 'photo', 'source', 'created_at'],
			sender_user_id: { fields: ['name'] }
		}
	},
	create: {
		fields: ['job_assignment_id', 'photo'],
		transform: function* (changes, ctx) {
			const rows = changes.map(({ set }) => set);
			const senders = rows.flatMap((row) =>
				row.source?.kind === 'message' ? [row.source.sender_id] : []
			);
			const keys = memberKeys(senders);
			const jobIds = [...new Set(rows.map((row) => row.job_assignment_id))];
			const { members, checked } = yield* Effect.all(
				{
					members:
						keys === null
							? Effect.succeed([])
							: ctx.query
									.sys_user({ name: 'default', where: keys.where })
									.pipe(Effect.map(({ rows }) => rows)),
					checked: ctx.query
						.job_assignments({
							name: 'row',
							as_of: 'write',
							where: { id: { in: jobIds }, suspicion_checked_at: { is_null: false } }
						})
						.pipe(Effect.map(({ rows }) => rows))
				},
				{ concurrency: 'unbounded' }
			);
			const sets = rows.map((row) => {
				const source = row.source ?? ({ kind: 'workspace_upload' } as const);
				const sender_user_id =
					source.kind === 'message' ? senderMemberId(source.sender_id, members) : null;
				return {
					...row,
					source,
					source_key: photoSourceKey(source, String(row.photo.id)),
					sender_user_id
				};
			});
			if (checked.length === 0) return sets;
			return {
				sets,
				with: {
					job_assignments: {
						update: checked.map((job) => ({
							target: { id: job.id, revision: job.revision },
							set: { suspicion_checked_at: null }
						}))
					}
				}
			};
		}
	},
	update: {
		fields: { exclude: ['job_assignment_id', 'photo', 'source_key', 'source', 'sender_user_id'] },
		transform: function* (changes, ctx) {
			const rewrite = changes.findIndex(({ before, set }) => {
				const keys = Object.keys(set);
				switch (before.inspection) {
					case 'pending':
						return set.inspection !== 'inspected' && set.inspection !== 'failed';
					case 'inspected':
						return (
							before.scene_embedding != null ||
							keys.length === 0 ||
							keys.some((key) => key !== 'scene_embedding' && key !== 'scene_attempts')
						);
					case 'failed':
						return true;
				}
			});
			if (rewrite >= 0)
				return yield* ctx.refuse('errors.photo_already_inspected', { row: rewrite });
			return changes.map(({ set }) => set);
		}
	},
	delete: {
		transform: function* (changes, ctx) {
			const jobIds = [...new Set(changes.map(({ before }) => before.job_assignment_id))];
			if (jobIds.length === 0) return;
			const checked = yield* ctx.query.job_assignments({
				name: 'row',
				as_of: 'write',
				where: { id: { in: jobIds }, suspicion_checked_at: { is_null: false } }
			});
			if (checked.rows.length === 0) return;
			return {
				with: {
					job_assignments: {
						update: checked.rows.map((job) => ({
							target: { id: job.id, revision: job.revision },
							set: { suspicion_checked_at: null }
						}))
					}
				}
			};
		}
	}
});
