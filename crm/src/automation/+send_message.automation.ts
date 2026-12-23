import { automation, is_instance } from '@norbital-ai/fuselage';
import { conversationId, workspaceMail } from '../lib/conversations.js';

/**
 * A message to a client: a reply in a thread (by mail in its mail thread, by WhatsApp in its chat), or a new mail to a
 * contact, which opens a thread filed under them.
 */
export default automation({
	description: 'automations.send_message.description',
	input: {
		activity: { kind: 'ref', to: 'activities', optional: true },
		contact: { kind: 'ref', to: 'contacts', optional: true },
		subject: { kind: 'text', optional: true },
		text: { kind: 'text', optional: true }
	},
	policies: ['hq_automation'],
	run: function* (input, ctx) {
		const text = input.text?.trim() ?? '';
		if (text === '') return yield* ctx.refuse('errors.message_empty');
		if (input.activity != null) {
			if (input.contact != null || input.subject != null)
				return yield* ctx.refuse('errors.invalid_message_mode');
			const thread =
				(yield* ctx.query({
					activities: {
						where: { id: { eq: input.activity } },
						fields: ['subject', 'handle'],
						limit: 1,
						source_message: { fields: ['conversation', 'integration'] }
					}
				})).activities.rows[0] ?? null;
			if (thread === null || thread.source_message == null)
				return yield* ctx.refuse('errors.conversation_missing');
			// a reply goes out through the workspace connection the conversation is on, never another account
			const on = thread.source_message.integration;
			const account =
				on === null
					? undefined
					: (yield* ctx.query({
							sys_integration: {
								where: { id: { eq: on }, owner: { is_null: true } },
								fields: ['integration'],
								limit: 1
							}
						})).sys_integration.rows[0];
			if (
				account === undefined ||
				!(is_instance('email', account) || is_instance('whatsapp', account))
			)
				return yield* ctx.refuse('errors.personal_no_reply');
			// a thread's conversation is the connection's own row: its id is what a chat reply is addressed to
			const key = thread.source_message.conversation;
			const chat =
				key === null
					? undefined
					: (yield* ctx.query({
							sys_conversation: {
								where: { id: { eq: conversationId(key) } },
								fields: ['thread'],
								limit: 1
							}
						})).sys_conversation.rows[0];
			if (chat === undefined) return yield* ctx.refuse('errors.conversation_missing');
			const conversation = chat.id;
			if (is_instance('whatsapp', account)) {
				yield* ctx.send(account.id, { to: conversation, text });
				return;
			}
			if (!thread.handle) return yield* ctx.refuse('errors.recipient_missing');
			yield* ctx.send(account.id, {
				to: [thread.handle],
				subject: thread.subject.startsWith('Re:') ? thread.subject : `Re: ${thread.subject}`,
				text,
				...(chat?.thread == null ? {} : { thread: chat.thread })
			});
			return;
		}
		if (input.contact == null) return yield* ctx.refuse('errors.recipient_missing');
		const contact =
			(yield* ctx.query({
				contacts: {
					output: 'crm',
					where: { id: { eq: input.contact } },
					fields: ['email'],
					limit: 1
				}
			})).contacts.rows[0] ?? null;
		if (!contact?.email) return yield* ctx.refuse('errors.contact_no_email');
		const mailbox = yield* workspaceMail(ctx);
		if (mailbox === null) return yield* ctx.refuse('errors.mailbox_missing');
		const subject = input.subject?.trim() || 'Workspace update';
		yield* ctx.send(mailbox, { to: [contact.email], subject, text });
	}
});
