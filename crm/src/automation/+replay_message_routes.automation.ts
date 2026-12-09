import { automation } from '@norbital-ai/fuselage';
import { matchContact } from '../lib/conversations.js';
import { skipRacedWrite } from '../lib/message-import.js';

/** Messages re-queued per write; the scan resumes from its last batch after a restart. */
const REPLAY_BATCH = 250;
const CHANNELS = [
	'email',
	'whatsapp',
	'telegram',
	'slack',
	'discord',
	'personal_email',
	'personal_whatsapp'
] as const;

/**
 * Re-queues for classification only the captured messages a change can route differently:
 * - a connection's classifier changed (`sys_integration` update): its non-manual ignored and review messages;
 * - contacts were added, or their handles or company changed (`contacts` effects pass them): the messages System 1
 *   ignored that come from one of their handles or were filed under one of them. A verdict a PIC cannot change (the
 *   classifier is off, before the import start) is never re-queued.
 */
export default automation({
	description:
		'Reconsiders captured history when customer PICs or connection classifier settings change.',
	on: [{ model: 'sys_integration', verbs: ['update'], changed: ['classifier'] }],
	input: { contacts: { kind: 'ref', to: 'contacts', many: true, optional: true } },
	policies: ['hq_automation'],
	concurrency: { max: 1 },
	run: function* ({ contacts }, ctx) {
		const initial: number = 0;
		if (
			ctx.trigger.kind === 'system' &&
			ctx.trigger.cause === 'write' &&
			ctx.trigger.model === 'sys_integration'
		) {
			if (ctx.trigger.records.length === 0) return;
			const changed = (yield* ctx.query({
				sys_integration: {
					where: {
						id: { in: [...ctx.trigger.records] },
						integration: { in: [...CHANNELS] }
					},
					fields: ['integration'],
					limit: ctx.trigger.records.length
				}
			})).sys_integration.rows;
			if (changed.length === 0) return;
			const total = yield* ctx.query(
				{
					activities: {
						where: {
							kind: { eq: 'message' },
							classification: { in: ['ignored', 'review'] },
							classified_by: { ne: 'manual' },
							source_message: { is_null: false },
							source_key: { in: changed.map((c) => c.id) }
						},
						fields: ['revision'],
						limit: REPLAY_BATCH
					}
				},
				function* (rows, { acc }) {
					yield* skipRacedWrite(
						ctx.act({
							'activities.update': rows.map((row) => ({
								target: { id: row.id, revision: row.revision },
								set: {
									classification: 'pending' as const,
									classified_by: null,
									classified_at: null,
									reason: 'Connection classifier changed. Automatic classification will retry.'
								}
							}))
						})
					);
					return acc + rows.length;
				},
				{ initial }
			);
			yield* ctx.progress({ text: `${total} messages queued for classification` });
			return;
		}
		if (contacts == null || contacts.length === 0)
			return yield* ctx.refuse('errors.record_unavailable');
		const changed = new Set(contacts);
		const people = (yield* ctx.query({
			contacts: {
				output: 'crm',
				where: { id: { in: contacts } },
				fields: ['email_key', 'phone_key', 'telegram_key', 'slack_key', 'discord_key'],
				limit: contacts.length
			}
		})).contacts.rows;
		// candidates: System 1's ignored messages no contact holds, or one of these holds; a handle decides which of them
		const total = yield* ctx.query(
			{
				activities: {
					where: {
						kind: { eq: 'message' },
						classification: { eq: 'ignored' },
						classified_by: { eq: 'model' },
						source_message: { is_null: false },
						or: [{ contact_id: { is_null: true } }, { contact_id: { in: contacts } }]
					},
					fields: ['handle', 'contact_id', 'revision'],
					limit: REPLAY_BATCH
				}
			},
			function* (rows, { acc }) {
				const affected = rows.filter(
					(row) =>
						(row.contact_id != null && changed.has(row.contact_id)) ||
						matchContact(row.handle ?? '', people) !== null
				);
				if (affected.length > 0)
					yield* skipRacedWrite(
						ctx.act({
							'activities.update': affected.map((row) => ({
								target: { id: row.id, revision: row.revision },
								set: {
									classification: 'pending' as const,
									classified_by: null,
									classified_at: null,
									reason: 'Customer contacts changed. Automatic classification will retry.'
								}
							}))
						})
					);
				return acc + affected.length;
			},
			{ initial }
		);
		yield* ctx.progress({ text: `${total} messages queued for classification` });
	}
});
