import * as Predicate from 'effect/Predicate';
import { isArray } from 'effect/Array';
import { Effect, Schema } from 'effect';
import {
	files_of,
	handle_key,
	id_of,
	is_instance,
	type AutomationCtx
} from '@norbital-ai/fuselage';

/** A message's `conversation` is its conversation's key held as text (no ref): the id a `sys_conversation` read filters by. */
export const conversationId = Schema.decodeUnknownSync(id_of('sys_conversation'));
/** What an assistant's turn, its envoy or a member keeps changing on a conversation while a run works from who is in it. */
export const TURN_STATE = [
	'outputs',
	'plan',
	'status',
	'lease_until',
	'lease_turn',
	'updated_at',
	'envoy',
	'model',
	'archived_at'
] as const;

/** The workspace's own active mailbox (no owner: not a member's personal account), or `null` while none is connected. */
export const workspaceMail = Effect.fnUntraced(function* (ctx: Pick<AutomationCtx, 'query'>) {
	const accounts = (yield* ctx.query.sys_integration({
		name: 'default',
		where: { integration: { eq: 'email' }, owner: { is_null: true }, active: { eq: true } },
		limit: 1,
		omit: ['status']
	})).rows;
	const account = accounts[0];
	return account !== undefined && is_instance('email', account) ? account.id : null;
});

/**
 * The workspace's own active conversation accounts (no owner; an envoy may answer on them): a notice `via` them reaches
 * each recipient member's WhatsApp, Telegram, Slack, Discord or email handle by direct message.
 */
export const workspaceChannels = Effect.fnUntraced(function* (ctx: Pick<AutomationCtx, 'query'>) {
	const accounts = (yield* ctx.query.sys_integration({
		name: 'default',
		where: {
			integration: { in: ['whatsapp', 'telegram', 'slack', 'discord', 'email'] },
			owner: { is_null: true },
			active: { eq: true }
		},
		omit: ['status']
	})).rows;
	return accounts.flatMap((account) =>
		is_instance('whatsapp', account) ||
		is_instance('telegram', account) ||
		is_instance('slack', account) ||
		is_instance('discord', account) ||
		is_instance('email', account)
			? [account.id]
			: []
	);
});

type Keyed = {
	email_key: string | null;
	phone_key: string | null;
	telegram_key: string | null;
	slack_key: string | null;
	discord_key: string | null;
};

/**
 * Whether a contact holds a `handle_key`: a Slack or Discord key leads with its platform, a Telegram key with `@`, an
 * address holds one, a number has none.
 */
const holdsKey = (contact: Keyed, key: string) =>
	key.startsWith('slack:')
		? contact.slack_key === key
		: key.startsWith('discord:')
			? contact.discord_key === key
			: key.startsWith('@')
				? contact.telegram_key === key
				: key.includes('@')
					? contact.email_key === key
					: contact.phone_key === key;

/** The contact a handle belongs to: exactly one match, else `null` (an unknown sender, or two contacts sharing it). */
export function matchContact<C extends Keyed>(handle: string, contacts: readonly C[]): C | null {
	const key = handle_key(handle);
	if (key === null) return null;
	const found = contacts.filter((c) => holdsKey(c, key));
	return found.length === 1 ? (found[0] ?? null) : null;
}

/** A stored JSON object's `key` (a message's `subject`, `to`), `undefined` when the value is not an object. */
export const jsonField = (value: unknown, key: string): unknown =>
	Predicate.isObject(value) ? value[key] : undefined;

/** A message's first stored audio attachment (a voice note), else `null`. */
export const voiceNote = (files: unknown) =>
	files_of(files).find((file) => file.mime.startsWith('audio/')) ?? null;

/** What a message says itself: nothing when its text only names the file it carries (`[Audio]`). */
export const wordsOf = (text: string | null) =>
	/^\[(Audio|Document|Image|Video)\b[^\]]*\]$/.test(text ?? '') ? '' : (text ?? '');

/** The first recipient of a stored sent mailbox item. */
export function sentMailHandle(mail: unknown): string {
	const recipients = jsonField(mail, 'to');
	return isArray(recipients) ? String(jsonField(recipients[0], 'address') ?? '') : '';
}

/** A group conversation's member handles (`sys_conversation.kind`/`participants`); a direct chat has none to add. */
export function groupParticipantHandles(kind: string | null, participants: unknown): string[] {
	if (kind !== 'group' || !isArray(participants)) return [];
	return participants.flatMap((participant) => {
		const handle = jsonField(participant, 'handle');
		return Predicate.isString(handle) ? [handle] : [];
	});
}
