import { automation, is_instance } from '@norbital-ai/fuselage';
import { conversationId, TURN_STATE, workspaceMail } from '../lib/conversations.js';

/**
 * A message to a client: a reply in its thread through the workspace connection the conversation is on (by mail or in
 * its chat), or a new mail to a contact from the workspace mailbox.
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
				(yield* ctx.query.activities({
					name: 'message',
					where: { id: { eq: input.activity } },
					limit: 1
				})).rows[0] ?? null;
			if (thread === null || thread.source_message == null)
				return yield* ctx.refuse('errors.conversation_missing');
			const on = thread.source_message.integration;
			const account =
				on === null
					? undefined
					: (yield* ctx.query.sys_integration({
							name: 'default',
							where: { id: { eq: on } },
							limit: 1,
							omit: ['status']
						})).rows[0];
			if (account === undefined) return yield* ctx.refuse('errors.conversation_missing');
			if (account.owner !== null) return yield* ctx.refuse('errors.personal_no_reply');
			const isChat =
				is_instance('whatsapp', account) ||
				is_instance('telegram', account) ||
				is_instance('slack', account) ||
				is_instance('discord', account);
			if (!isChat && !is_instance('email', account))
				return yield* ctx.refuse('errors.unsupported_reply_channel');
			const key = thread.source_message.conversation;
			const chat =
				key === null
					? undefined
					: (yield* ctx.query.sys_conversation({
							name: 'default',
							where: { id: { eq: conversationId(key) } },
							limit: 1,
							omit: ['inputs', ...TURN_STATE]
						})).rows[0];
			if (chat === undefined) return yield* ctx.refuse('errors.conversation_missing');
			if (is_instance('whatsapp', account)) {
				yield* ctx.send(account.id, { to: chat.id, text });
				return;
			}
			if (is_instance('telegram', account)) {
				yield* ctx.send(account.id, { to: chat.id, text });
				return;
			}
			if (is_instance('slack', account)) {
				yield* ctx.send(account.id, { to: chat.id, text });
				return;
			}
			if (is_instance('discord', account)) {
				yield* ctx.send(account.id, { to: chat.id, text });
				return;
			}
			if (!is_instance('email', account))
				return yield* ctx.refuse('errors.unsupported_reply_channel');
			if (!thread.handle) return yield* ctx.refuse('errors.recipient_missing');
			yield* ctx.send(account.id, {
				to: [thread.handle],
				subject: thread.subject.startsWith('Re:') ? thread.subject : `Re: ${thread.subject}`,
				text,
				...(chat.thread == null ? {} : { thread: chat.thread })
			});
			return;
		}
		if (input.contact == null) return yield* ctx.refuse('errors.recipient_missing');
		const contact =
			(yield* ctx.query.contacts({
				name: 'card',
				where: { id: { eq: input.contact } },
				limit: 1
			})).rows[0] ?? null;
		if (!contact?.email) return yield* ctx.refuse('errors.contact_no_email');
		const mailbox = yield* workspaceMail(ctx);
		if (mailbox === null) return yield* ctx.refuse('errors.mailbox_missing');
		const subject = input.subject?.trim() || 'Workspace update';
		yield* ctx.send(mailbox, { to: [contact.email], subject, text });
	}
});
