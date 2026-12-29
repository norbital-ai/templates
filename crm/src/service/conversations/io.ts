// Thin ctx/Effect/Fuselage adapter for workspace mail/channels, conversation id decode, handle_key lookup, and voice notes.
import { Effect, Schema } from 'effect';
import { files_of, handle_key, id_of, type AutomationCtx } from '@norbital-ai/fuselage';
import { matchContactByKey, type KeyedContact } from './+service.js';

/** A message's `conversation` is its conversation's key held as text (no ref): the id a `sys_conversation` read filters by. */
export const conversationId = Schema.decodeUnknownSync(id_of('sys_conversation'));

/** The workspace's own active mailbox (no owner: not a member's personal account), or `null` while none is connected. */
export const workspaceMail = Effect.fnUntraced(function* (ctx: Pick<AutomationCtx, 'query'>) {
	const accounts = yield* ctx.query.sys_integration({
		name: 'default',
		where: { integration: { eq: 'email' }, owner: { is_null: true }, active: { eq: true } },
		limit: 1,
		omit: ['status']
	});
	return accounts.rows[0]?.id ?? null;
});

/**
 * The workspace's own active conversation accounts (no owner; an envoy may answer on them): a notice `via` them reaches
 * each recipient member's WhatsApp, Telegram, Slack, Discord or email handle by direct message.
 */
export const workspaceChannels = Effect.fnUntraced(function* (ctx: Pick<AutomationCtx, 'query'>) {
	const accounts = yield* ctx.query.sys_integration({
		name: 'default',
		where: {
			integration: { in: ['whatsapp', 'telegram', 'slack', 'discord', 'email'] },
			owner: { is_null: true },
			active: { eq: true }
		},
		omit: ['status']
	});
	return accounts.rows.map(({ id }) => id);
});

/** The contact a handle belongs to: exactly one match, else `null` (an unknown sender, or two contacts sharing it). */
export function matchContact<C extends KeyedContact>(
	handle: string,
	contacts: readonly C[]
): C | null {
	return matchContactByKey(handle_key(handle), contacts);
}

/** A message's first stored audio attachment (a voice note), else `null`. */
export const voiceNote = (files: unknown) =>
	files_of(files).find((file) => file.mime.startsWith('audio/')) ?? null;
