/**
 * Pure zero-dep conversation handle normalization, contact matching, JSON field lookup,
 * and stored attachment / voice-note extraction shared across message sync and intake.
 */

const DEFAULT_MAX_FILE_BYTES = 20 * 1024 * 1024;

export type KeyedContact = {
	readonly email_key: string | null;
	readonly phone_key: string | null;
};

export type StoredAttachment = {
	readonly id: string;
	readonly name: string;
	readonly mime: string;
};

const isJsonObject = (value: unknown): value is Readonly<Record<string, unknown>> =>
	typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * Normalizes a conversation handle into a comparable lowercase key:
 * - `slack:U012AB` -> `'slack:u012ab'`
 * - `discord:@1234` -> `'discord:1234'`
 * - `telegram:@Avery`, `telegram:avery`, `@Avery` -> `'@avery'`
 * - `Avery <AVERY@Example.test>` -> `'avery@example.test'`
 * - `whatsapp:+65 8123 4501`, `6581234501@s.whatsapp.net` -> `'6581234501'`
 * Returns `null` for group/LID JIDs (`@g.us`, `@lid`) or unmatched inputs.
 */
export function normalizeHandleKey(handle: string): string | null {
	const trimmed = handle.trim();
	if (trimmed === '') return null;
	const platform = trimmed.match(/^(slack|discord):\s*@?(\S+)$/i);
	if (platform !== null) {
		const kind = platform[1];
		const id = platform[2];
		if (kind !== undefined && id !== undefined) {
			return `${kind.toLowerCase()}:${id.toLowerCase()}`;
		}
	}
	const telegram = trimmed.match(/^(?:telegram:\s*@?|@)([^\s@]+)$/i)?.[1];
	if (telegram !== undefined) return `@${telegram.toLowerCase()}`;
	const lowered = trimmed.toLowerCase();
	if (lowered.endsWith('@lid') || lowered.endsWith('@g.us')) return null;
	const mail = trimmed.match(/[^\s<>"]+@[^\s<>"]+\.[^\s<>"]+/)?.[0];
	if (mail !== undefined && !mail.toLowerCase().endsWith('.whatsapp.net')) {
		return mail.toLowerCase();
	}
	const digits = trimmed
		.replace(/^whatsapp:/i, '')
		.replace(/[:@].*$/, '')
		.replace(/\D/g, '');
	return digits.length >= 6 ? digits : null;
}

const holdsKey = (contact: KeyedContact, key: string): boolean =>
	key.includes('@') ? contact.email_key === key : contact.phone_key === key;

/** The contact a WhatsApp or email handle belongs to: exactly one match, else `null`. */
export function matchContact<C extends KeyedContact>(
	handle: string,
	contacts: readonly C[]
): C | null {
	const key = normalizeHandleKey(handle);
	if (key === null) return null;
	const found = contacts.filter((c) => holdsKey(c, key));
	return found.length === 1 ? (found[0] ?? null) : null;
}

/** A stored JSON object's own `key`, `undefined` when the value is not a plain JSON object. */
export function jsonField(value: unknown, key: string): unknown {
	return isJsonObject(value) && Object.hasOwn(value, key) ? value[key] : undefined;
}

/** Safely extracts stored attachment references (`{ id, name, mime }`) from a raw JSON array. */
export function extractStoredAttachments(
	raw: unknown,
	maxBytes = DEFAULT_MAX_FILE_BYTES
): readonly StoredAttachment[] {
	if (!Array.isArray(raw)) return [];
	const out: StoredAttachment[] = [];
	for (const entry of raw) {
		if (!isJsonObject(entry)) continue;
		const id = entry['id'];
		const name = entry['name'];
		const mime = entry['mime'];
		const bytes = entry['bytes'];
		if (
			typeof id === 'string' &&
			id.length >= 1 &&
			typeof name === 'string' &&
			typeof mime === 'string' &&
			mime.length >= 1 &&
			typeof bytes === 'number' &&
			Number.isFinite(bytes) &&
			bytes >= 0 &&
			bytes <= maxBytes
		) {
			out.push({ id, name, mime });
		}
	}
	return out;
}

/** A message's first stored audio attachment (a voice note), else `null`. */
export function voiceNote(files: unknown): StoredAttachment | null {
	return extractStoredAttachments(files).find((file) => file.mime.startsWith('audio/')) ?? null;
}

/** The first recipient of a stored sent mailbox item, or `null` when absent. */
export function sentMailHandle(mail: unknown): string | null {
	const recipients = jsonField(mail, 'to');
	if (!Array.isArray(recipients)) return null;
	const address = jsonField(recipients[0], 'address');
	return typeof address === 'string' && address.trim() !== '' ? address : null;
}

/** A group conversation's member handles (`sys_conversation.kind`/`participants`). */
export function groupParticipantHandles(kind: string | null, participants: unknown): string[] {
	if (kind !== 'group' || !Array.isArray(participants)) return [];
	const out: string[] = [];
	for (const participant of participants) {
		const handle = jsonField(participant, 'handle');
		if (typeof handle === 'string') out.push(handle);
	}
	return out;
}
