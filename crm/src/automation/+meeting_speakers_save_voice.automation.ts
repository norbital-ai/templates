import { Effect } from 'effect';
import { automation } from '@norbital-ai/fuselage';
import { enrol, recognise, VOICE_PROFILE_LIMIT } from '../service/voice/+service.js';

export default automation({
	mode: 'call',
	description: 'automations.meeting_speakers_save_voice.description',
	input: {
		meeting_speakers: { kind: 'rows', of: 'meeting_speakers' },
		contact: { kind: 'ref', to: 'contacts' },
		embedding: { kind: 'vector', dim: 512, metric: 'cosine' },
		consent: { kind: 'bool', default: false },
		automatic: { kind: 'bool', default: false }
	},
	policies: ['crm_system'],
	starters: ['sales'],
	run: function* (input, ctx) {
		if (!ctx.starter?.policies.includes('sales')) return yield* ctx.refuse('errors.sales_only');
		const [target, ...rest] = input.meeting_speakers;
		if (target === undefined || rest.length > 0) return yield* ctx.refuse('errors.one_speaker');
		if (target.voice_enrolled_at != null) return;
		const contact =
			(yield* ctx.query.contacts({ name: 'voice', where: { id: { eq: input.contact } }, limit: 1 }))
				.rows[0] ?? null;
		if (contact === null) return yield* ctx.refuse('errors.contact_missing');
		if (contact.voice_consent_at == null && !input.consent)
			return yield* ctx.refuse('errors.voice_consent');
		if (target.contact !== contact.id) {
			if (!input.automatic || target.contact != null)
				return yield* ctx.refuse('errors.voice_assign_first');
			const meeting =
				(yield* ctx.query.activities({
					name: 'row',
					where: { id: { eq: target.meeting } },
					limit: 1
				})).rows[0] ?? null;
			if (meeting === null) return yield* ctx.refuse('errors.meeting_unavailable');
			const { meeting_speakers: taken, contacts: profiles } = yield* Effect.all(
				{
					meeting_speakers: ctx.query.meeting_speakers({
						name: 'row',
						where: { meeting: { eq: meeting.id }, contact: { eq: contact.id } },
						limit: 1
					}),
					contacts: ctx.query.contacts({
						name: 'voice',
						where: {
							voice_samples: { gt: 0 },
							voice_consent_at: { is_null: false },
							...(meeting.company == null ? {} : { company_id: { eq: meeting.company } })
						},
						order_by: { voice_enrolled_at: 'desc' },
						limit: VOICE_PROFILE_LIMIT
					})
				},
				{ concurrency: 'unbounded' }
			);
			// a voice is assigned without a person only when it was compared with every consenting profile
			if (profiles.next != null) return yield* ctx.refuse('errors.voice_confirm');
			const match = recognise(
				input.embedding,
				profiles.rows.flatMap((profile) =>
					profile.voice_embedding == null
						? []
						: [{ id: profile.id, name: profile.full_name, embedding: profile.voice_embedding }]
				)
			);
			if (match?.id !== contact.id || taken.rows.length > 0)
				return yield* ctx.refuse('errors.voice_confirm');
		}
		if (Math.hypot(...input.embedding) === 0) return yield* ctx.refuse('errors.voice_too_short');
		const { rows: enrolled } = yield* ctx.query.meeting_speakers({
			name: 'row',
			where: {
				meeting: { eq: target.meeting },
				contact: { eq: contact.id },
				voice_enrolled_at: { is_null: false }
			},
			limit: 1
		});
		// A diarizer can split one person into several labels; the meeting still counts once.
		if (enrolled.length > 0) {
			yield* ctx.update.meeting_speakers([
				{
					target,
					set: { voice_enrolled_at: enrolled[0]?.voice_enrolled_at ?? ctx.now }
				}
			]);
			return;
		}
		// the profile and the speaker commit together, each at the revision this run read
		yield* ctx.transaction([
			ctx.update.contacts([
				{
					target: contact,
					set: {
						voice_embedding: enrol(contact.voice_embedding, contact.voice_samples, input.embedding),
						voice_samples: contact.voice_samples + 1,
						voice_enrolled_at: ctx.now,
						...(contact.voice_consent_at == null ? { voice_consent_at: ctx.now } : {}),
						...(input.automatic ? { voice_last_match_at: ctx.now } : {})
					}
				}
			]),
			ctx.update.meeting_speakers([
				{
					target,
					set: { contact: contact.id, voice_enrolled_at: ctx.now }
				}
			])
		]);
	}
});
