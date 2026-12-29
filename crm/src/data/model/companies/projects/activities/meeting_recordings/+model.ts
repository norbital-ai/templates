import { Effect } from 'effect';
import { model } from '@norbital-ai/fuselage';
import { deriveFrom } from '../../../../../../service/evidence/io.js';

/**
 * One audio or video recording on an activity (a meeting can have several). Each recording owns its audio file,
 * its server-transcribed segments and its separated speakers (`meeting_speakers`), so audio + transcript + speakers
 * stay together as one unit.
 */
export default model('meeting_recordings', {
	description: 'models.meeting_recordings.description',
	icon: 'lucide:mic',
	record_label:
		'record.title != null ? record.title : record.audio != null ? record.audio.name : "Recording"',
	fields: {
		meeting: { kind: 'ref', to: 'activities', inverse: 'recordings', owned: true },
		title: { kind: 'text', optional: true },
		audio: { kind: 'file', accept: ['audio/*', 'video/*'], max: '20MiB' },
		transcription: {
			kind: 'enum',
			values: ['pending', 'done', 'failed', 'unavailable'],
			default: 'pending'
		},
		transcription_error: { kind: 'text', optional: true },
		language: { kind: 'text', optional: true },
		segments: {
			kind: 'json',
			optional: true,
			shape: {
				kind: 'object',
				many: true,
				fields: {
					speaker: { kind: 'text' },
					start: { kind: 'number' },
					end: { kind: 'number' },
					text: { kind: 'text' }
				}
			}
		}
	},
	indexes: { by_meeting: { on: ['meeting'] } },
	queries: {
		default: {
			fields: 'all',
			speakers: {
				fields: ['label', 'name', 'contact', 'voice_enrolled_at'],
				contact: { fields: ['full_name'] }
			}
		},
		row: { fields: 'all' },
		// what was said, and by whom
		transcript: {
			fields: ['meeting', 'title', 'segments'],
			speakers: { fields: ['label', 'name', 'contact'], contact: { fields: ['full_name'] } }
		}
	},
	create: {
		fields: 'all',
		transform: function* (changes) {
			return changes.map(({ set, after }) => ({
				...set,
				...(after.title == null || after.title.trim() === ''
					? { title: after.audio?.name ?? null }
					: {}),
				...(set.transcription === undefined || set.transcription === 'pending'
					? {
							transcription: 'pending' as const,
							transcription_error: null,
							segments: null,
							language: null
						}
					: {})
			}));
		},
		effect: function* (changes, ctx) {
			const ids = changes.flatMap(({ after }) =>
				after.transcription === 'pending' ? [after.id] : []
			);
			if (ids.length > 0) yield* ctx.schedule('transcribe_meeting', { recording_ids: ids });
		}
	},
	update: {
		fields: 'all',
		transform: function* (changes) {
			return changes.map(({ before, set }) =>
				set.audio != null && set.audio.id !== before.audio?.id
					? {
							...set,
							transcription: 'pending' as const,
							transcription_error: null,
							segments: null,
							language: null
						}
					: set
			);
		},
		effect: function* (changes, ctx) {
			const pendingIds = changes.flatMap(({ before, after }) =>
				before.transcription !== after.transcription && after.transcription === 'pending'
					? [after.id]
					: []
			);
			if (pendingIds.length > 0)
				yield* ctx.schedule('transcribe_meeting', { recording_ids: pendingIds });

			const transcriptMeetings = [
				...new Set(
					changes.flatMap(({ before, after }) =>
						JSON.stringify(before.segments) !== JSON.stringify(after.segments)
							? [after.meeting]
							: []
					)
				)
			];
			if (transcriptMeetings.length > 0) {
				const parents = (yield* ctx.query.activities({
					name: 'filing',
					where: { id: { in: transcriptMeetings } }
				})).rows;
				yield* deriveFrom(
					parents.filter(
						(row) =>
							(row.project_id != null || row.company != null) &&
							(row.kind !== 'message' || row.classification === 'useful')
					),
					ctx
				);
			}
		}
	},
	delete: {}
});
