import { Effect } from 'effect';
import { automation } from '@norbital-ai/fuselage';

/**
 * Transcribes meeting recordings (`meeting_recordings`) via the host's ingest (Norbital Convert) with speakers
 * separated, then schedules `meeting_notes` for their meetings.
 */
export default automation({
	description: 'Transcribes a meeting recording with speakers separated.',
	input: {
		recording_ids: { kind: 'ref', to: 'meeting_recordings', many: true }
	},
	policies: ['hq_automation'],
	retry: { attempts: 3, backoff: '1min' },
	run: function* ({ recording_ids }, ctx) {
		const { rows } = (yield* ctx.query({
			meeting_recordings: {
				where: {
					id: { in: recording_ids },
					transcription: { eq: 'pending' }
				},
				fields: ['meeting', 'audio', 'revision'],
				speakers: { fields: ['label', 'revision'] }
			}
		})).meeting_recordings;
		const notedMeetings = new Set<(typeof rows)[number]['meeting']>();
		const speakerDeletes: {
			target: { id: (typeof rows)[number]['speakers'][number]['id']; revision: number };
		}[] = [];
		const speakerCreates: {
			meeting: (typeof rows)[number]['meeting'];
			recording: (typeof rows)[number]['id'];
			label: string;
		}[] = [];
		const recordingUpdates: {
			target: { id: (typeof rows)[number]['id']; revision: number };
			set:
				| { transcription: 'unavailable' | 'failed'; transcription_error: string }
				| {
						transcription: 'done';
						transcription_error: null;
						segments: { speaker: string; start: number; end: number; text: string }[];
				  };
		}[] = [];
		for (const rec of rows) {
			const heard = yield* ctx.convert.ingest(rec.audio, { diarize: true }).pipe(
				Effect.map((got) =>
					got.kind === 'document' && got.transcript !== undefined
						? {
								ok: true as const,
								segments: got.transcript.segments
							}
						: {
								ok: false as const,
								transcription: 'failed' as const,
								transcription_error: 'Transcription returned no transcript data.'
							}
				),
				Effect.catchTags({
					Unavailable: (error) =>
						Effect.succeed({
							ok: false as const,
							transcription: 'unavailable' as const,
							transcription_error: error.reason
						}),
					FacilityFailure: (error) =>
						Effect.succeed({
							ok: false as const,
							transcription: 'failed' as const,
							transcription_error: error.message
						})
				})
			);
			if (!heard.ok) {
				recordingUpdates.push({
					target: { id: rec.id, revision: rec.revision },
					set: {
						transcription: heard.transcription,
						transcription_error: heard.transcription_error
					}
				});
				continue;
			}
			const segments = heard.segments.map((s) => ({
				speaker: s.speaker,
				start: s.start,
				end: s.end,
				text: s.text
			}));
			const voices = [...new Set(segments.map((s) => s.speaker))];
			for (const s of rec.speakers) {
				speakerDeletes.push({ target: { id: s.id, revision: s.revision } });
			}
			for (const label of voices) {
				speakerCreates.push({ meeting: rec.meeting, recording: rec.id, label });
			}
			recordingUpdates.push({
				target: { id: rec.id, revision: rec.revision },
				set: {
					transcription: 'done',
					transcription_error: null,
					segments
				}
			});
			notedMeetings.add(rec.meeting);
		}
		if (recordingUpdates.length > 0) {
			const key = `transcribe-recs:${rows.map((rec) => `${rec.id}:${rec.revision}`).join(',')}`;
			yield* ctx.act(
				{
					...(speakerDeletes.length > 0 ? { 'meeting_speakers.delete': speakerDeletes } : {}),
					...(speakerCreates.length > 0 ? { 'meeting_speakers.create': speakerCreates } : {}),
					'meeting_recordings.update': recordingUpdates
				},
				{ key }
			);
		}
		for (const meeting of notedMeetings) {
			yield* ctx.schedule(
				'meeting_notes',
				{ meeting },
				{ at: ctx.now, key: `meeting-notes:${meeting}` }
			);
		}
	}
});
