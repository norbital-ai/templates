// Pure zero-runtime-dep conversation handle matching, message text cleaning, and participant extraction service.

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

export type KeyedContact = {
	readonly email_key: string | null;
	readonly phone_key: string | null;
	readonly telegram_key: string | null;
	readonly slack_key: string | null;
	readonly discord_key: string | null;
};

/**
 * Whether a contact holds a `handle_key`: a Slack or Discord key leads with its platform, a Telegram key with `@`, an
 * address holds one, a number has none.
 */
export const holdsContactKey = (contact: KeyedContact, key: string): boolean =>
	key.startsWith('slack:')
		? contact.slack_key === key
		: key.startsWith('discord:')
			? contact.discord_key === key
			: key.startsWith('@')
				? contact.telegram_key === key
				: key.includes('@')
					? contact.email_key === key
					: contact.phone_key === key;

/** The contact a normalized handle key belongs to: exactly one match, else `null` (unknown or ambiguous). */
export function matchContactByKey<C extends KeyedContact>(
	key: string | null,
	contacts: readonly C[]
): C | null {
	if (key === null) return null;
	const found = contacts.filter((c) => holdsContactKey(c, key));
	return found.length === 1 ? (found[0] ?? null) : null;
}

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
	typeof value === 'object' && value !== null && !Array.isArray(value);

/** A stored JSON object's `key` (a message's `subject`, `to`), `undefined` when the value is not an object. */
export const jsonField = (value: unknown, key: string): unknown =>
	isRecord(value) ? value[key] : undefined;

/** What a message says itself: nothing when its text only names the file it carries (`[Audio]`). */
export const wordsOf = (text: string | null): string =>
	/^\[(Audio|Document|Image|Video)\b[^\]]*\]$/.test(text ?? '') ? '' : (text ?? '');

/** The first recipient of a stored sent mailbox item. */
export function sentMailHandle(mail: unknown): string {
	const recipients = jsonField(mail, 'to');
	return Array.isArray(recipients) ? String(jsonField(recipients[0], 'address') ?? '') : '';
}

/** A group conversation's member handles (`sys_conversation.kind`/`participants`); a direct chat has none to add. */
export function groupParticipantHandles(kind: string | null, participants: unknown): string[] {
	if (kind !== 'group' || !Array.isArray(participants)) return [];
	return participants.flatMap((participant) => {
		const handle = jsonField(participant, 'handle');
		return typeof handle === 'string' ? [handle] : [];
	});
}
