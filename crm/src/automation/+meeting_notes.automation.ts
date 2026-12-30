import { automation, PlainDate } from '@norbital-ai/fuselage';
import { DateTime, Effect } from 'effect';
import { cap, normalizeActionTitle, PROMPT_MAX, transcriptPrompt } from '../service/ai/+service.js';

export default automation({
	description: 'automations.meeting_notes.description',
	input: { meeting: { kind: 'ref', to: 'activities' } },
	policies: ['crm_system'],
	starters: ['sales'],
	concurrency: { max: 4 },
	run: function* ({ meeting }, ctx) {
		if (ctx.trigger.kind !== 'system' && !ctx.starter?.policies.includes('sales'))
			return yield* ctx.refuse('errors.sales_only');
		const [activityAnswer, recordingsAnswer] = yield* Effect.all([
			ctx.query.activities({
				name: 'minutes',
				where: { id: { eq: meeting } },
				limit: 1,
				omit: ['attendees', 'notes', 'speakers']
			}),
			ctx.query.meeting_recordings({
				name: 'transcript',
				where: { meeting: { eq: meeting } },
				order_by: { created_at: 'asc' }
			})
		]);
		const row = activityAnswer.rows[0] ?? null;
		if (row === null) return yield* ctx.refuse('errors.meeting_missing');

		const parts: string[] = [];
		const recRows = recordingsAnswer.rows.filter((r) => (r.segments?.length ?? 0) > 0);
		for (const [idx, rec] of recRows.entries()) {
			const recNames = Object.fromEntries(
				rec.speakers.map((s): [string, string] => [
					s.label,
					s.contact?.full_name ?? s.name ?? s.label
				])
			);
			const text = transcriptPrompt(rec.segments ?? [], recNames);
			if (recRows.length > 1) {
				parts.push(`### ${rec.title ?? `Recording ${idx + 1}`}\n${text}`);
			} else {
				parts.push(text);
			}
		}
		const combinedTranscript = cap(parts.join('\n\n'), PROMPT_MAX);
		if (combinedTranscript.trim() === '') return yield* ctx.refuse('errors.meeting_no_transcript');

		const existingTitles = row.action_items.map((item) => item.subject);
		const existingHint =
			existingTitles.length > 0
				? `\nExisting action items already logged for this meeting (reuse the exact title if referring to the same action, do not create duplicates): ${JSON.stringify(existingTitles)}`
				: '';

		const notes = yield* ctx.ai.sys_2.infer({
			mode: 'single',
			system:
				'You take minutes for the team from a meeting transcript. Report only what was said. Never invent owners, dates or commitments.',
			prompt: `Meeting "${row.subject}" on ${row.occurred_at}. From the transcript below write: a short summary (Markdown, a few bullets), the decisions made, the requirements the client stated, and the action items (each a short imperative title, the person named as responsible if one was, and in how many days it is due if a deadline was said).${existingHint}\n\n${combinedTranscript}`,
			output: {
				kind: 'object',
				fields: {
					summary: { kind: 'text' },
					decisions: { kind: 'text', many: true },
					requirements: { kind: 'text', many: true },
					actions: {
						kind: 'object',
						many: true,
						fields: {
							title: { kind: 'text' },
							owner: { kind: 'text', optional: true },
							due_in_days: { kind: 'int', min: 0, max: 365, optional: true }
						}
					}
				}
			}
		});
		const markdown = [
			'## Summary',
			notes.summary,
			...(notes.decisions.length > 0
				? ['## Decisions', notes.decisions.map((d) => `- ${d}`).join('\n')]
				: []),
			...(notes.requirements.length > 0
				? ['## Requirements', notes.requirements.map((r) => `- ${r}`).join('\n')]
				: []),
			...(notes.actions.length > 0
				? [
						'## Action items',
						notes.actions.map((x) => `- ${x.title}${x.owner ? ` — ${x.owner}` : ''}`).join('\n')
					]
				: [])
		].join('\n\n');
		const by = ctx.trigger;
		const owner =
			by.kind === 'person' && by.actor.kind === 'member' ? by.actor.id : (row.owner ?? null);
		const made = new Set(existingTitles.map(normalizeActionTitle));
		const actions = notes.actions.filter((x) => {
			const key = normalizeActionTitle(x.title);
			if (key === '' || made.has(key)) return false;
			made.add(key);
			return true;
		});
		yield* ctx.transaction([
			ctx.update.activities([
				{
					target: { id: row.id, revision: row.revision },
					set: { notes: markdown, notes_at: ctx.now }
				}
			]),
			...(actions.length === 0
				? []
				: [
						ctx.create.tasks(
							actions.map((x) => ({
								subject: x.title,
								due_on: PlainDate.unsafe(
									DateTime.formatIsoDate(
										DateTime.add(DateTime.makeUnsafe(ctx.today), { days: x.due_in_days ?? 7 })
									)
								),
								meeting,
								...(owner === null ? {} : { owner }),
								...(x.owner ? { detail: `Named in the meeting: ${x.owner}` } : {}),
								...(row.project_id == null ? {} : { project_id: row.project_id }),
								...(row.company == null ? {} : { company: row.company })
							}))
						)
					])
		]);
		yield* ctx.schedule(
			'write_meeting_document',
			{ activity: meeting },
			{ key: `meeting-document:${meeting}` }
		);
	}
});
