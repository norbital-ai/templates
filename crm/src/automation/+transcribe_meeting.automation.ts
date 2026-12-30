import { Effect } from 'effect';
import { automation, type Id } from '@norbital-ai/fuselage';
import { wordsOf } from '../service/conversations/+service.js';

const VOICE_FALLBACK = /^\[voice note — transcription (?:failed|unavailable)\]$/;
const stripVoiceFallback = (detail: string | null | undefined) =>
	wordsOf(detail ?? null)
		.split('\n')
		.filter((line) => !VOICE_FALLBACK.test(line.trim()))
		.join('\n')
		.trim();

/**
 * Transcribes recordings (`meeting_recordings`) via the host's ingest (Norbital Convert). A meeting's speakers are
 * separated and `meeting_notes` scheduled; a voice note's transcript becomes its message's detail, which then awaits
 * classification.
 */
export default automation({
	description: 'automations.transcribe_meeting.description',
	input: {
		recording_ids: { kind: 'ref', to: 'meeting_recordings', many: true }
	},
	policies: ['hq_automation'],
	starters: ['sales'],
	concurrency: { max: 4 },
	retry: { attempts: 3, backoff: '1min' },
	run: function* ({ recording_ids }, ctx) {
		const { rows } = yield* ctx.query.meeting_recordings({
			name: 'default',
			where: {
				id: { in: recording_ids },
				transcription: { eq: 'pending' }
			},
			omit: ['speakers.contact']
		});
		if (rows.length === 0) return;

		const messageIds = [...new Set(rows.map((r) => r.meeting))];
		const messages = (yield* ctx.query.activities({
			name: 'voice_note',
			where: { id: { in: messageIds }, kind: { eq: 'message' } },
			limit: messageIds.length
		})).rows;
		const messageById = new Map(messages.map((message) => [message.id, message]));

		const notedMeetings = new Set<Id<'activities'>>();
		const speakerDeletes: {
			target: { id: Id<'meeting_speakers'>; revision: number };
		}[] = [];
		const speakerCreates: {
			meeting: Id<'activities'>;
			recording: Id<'meeting_recordings'>;
			label: string;
		}[] = [];
		const recordingUpdates: {
			target: { id: Id<'meeting_recordings'>; revision: number };
			set:
				| { transcription: 'unavailable' | 'failed'; transcription_error: string }
				| {
						transcription: 'done';
						transcription_error: null;
						segments: { speaker: string; start: number; end: number; text: string }[];
				  };
		}[] = [];
		const activityUpdates = new Map<
			Id<'activities'>,
			{
				target: { id: Id<'activities'>; revision: number };
				set: {
					detail: string;
					classification?: 'pending';
					classified_at?: null;
					classified_by?: null;
				};
			}
		>();

		for (const rec of rows) {
			const message = messageById.get(rec.meeting);
			const heard = yield* ctx.convert.ingest(rec.audio, { diarize: message === undefined }).pipe(
				Effect.map((got) =>
					got.kind === 'document' && got.transcript !== undefined
						? { ok: true as const, segments: got.transcript.segments }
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
				if (message !== undefined) {
					const fallback =
						heard.transcription === 'unavailable'
							? '[voice note — transcription unavailable]'
							: '[voice note — transcription failed]';
					const detail = [stripVoiceFallback(message.detail), fallback]
						.filter((p) => p !== '')
						.join('\n');
					activityUpdates.set(message.id, {
						target: { id: message.id, revision: message.revision },
						set: {
							detail,
							...(message.classification == null ? { classification: 'pending' as const } : {})
						}
					});
				}
				continue;
			}

			const segments = heard.segments.map((s) => ({
				speaker: s.speaker,
				start: s.start,
				end: s.end,
				text: s.text
			}));
			recordingUpdates.push({
				target: { id: rec.id, revision: rec.revision },
				set: {
					transcription: 'done',
					transcription_error: null,
					segments
				}
			});

			if (message !== undefined) {
				const transcriptText = segments.map((s) => s.text.trim()).join(' ');
				const detail = [stripVoiceFallback(message.detail), transcriptText]
					.filter((p) => p !== '')
					.join('\n');
				activityUpdates.set(message.id, {
					target: { id: message.id, revision: message.revision },
					set: {
						detail,
						...(message.classified_by === 'manual'
							? {}
							: { classification: 'pending' as const, classified_at: null, classified_by: null })
					}
				});
			} else {
				const voices = [...new Set(segments.map((s) => s.speaker))];
				for (const s of rec.speakers) {
					speakerDeletes.push({ target: { id: s.id, revision: s.revision } });
				}
				for (const label of voices) {
					speakerCreates.push({ meeting: rec.meeting, recording: rec.id, label });
				}
				notedMeetings.add(rec.meeting);
			}
		}

		if (recordingUpdates.length > 0) {
			const key = `transcribe-recs:${rows.map((rec) => `${rec.id}:${rec.revision}`).join(',')}`;
			yield* ctx.transaction(
				[
					...(speakerDeletes.length > 0 ? [ctx.delete.meeting_speakers(speakerDeletes)] : []),
					...(speakerCreates.length > 0 ? [ctx.create.meeting_speakers(speakerCreates)] : []),
					ctx.update.meeting_recordings(recordingUpdates),
					...(activityUpdates.size > 0
						? [ctx.update.activities([...activityUpdates.values()])]
						: [])
				],
				{ key }
			);
		}
		if ([...activityUpdates.values()].some((u) => u.set.classification === 'pending')) {
			yield* ctx.schedule('classify_messages', {}, { key: 'crm-voice-note-transcribed' });
		}
		for (const meeting of notedMeetings) {
			yield* ctx.schedule('meeting_notes', { meeting }, { key: `meeting-notes:${meeting}` });
		}
	}
});
