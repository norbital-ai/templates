import * as Predicate from 'effect/Predicate';
import { isArray } from 'effect/Array';
import { Schema } from 'effect';
import { files_of, handle_key, id_of } from '@norbital-ai/fuselage';

/** A message's `conversation` is its conversation's key held as text (no ref): the id a `sys_conversation` read filters by. */
export const conversationId = Schema.decodeUnknownSync(id_of('sys_conversation'));

type Keyed = {
	email_key: string | null;
	phone_key: string | null;
};

const holdsKey = (contact: Keyed, key: string) =>
	key.includes('@') ? contact.email_key === key : contact.phone_key === key;

/** The contact a WhatsApp or email handle belongs to: exactly one match, else `null`. */
export function matchContact<C extends Keyed>(handle: string, contacts: readonly C[]): C | null {
	const key = handle_key(handle);
	if (key === null) return null;
	const found = contacts.filter((c) => holdsKey(c, key));
	return found.length === 1 ? (found[0] ?? null) : null;
}

/** A stored JSON object's `key`, `undefined` when the value is not an object. */
export const jsonField = (value: unknown, key: string): unknown =>
	Predicate.isObject(value) ? value[key] : undefined;

/** A message's first stored audio attachment (a voice note), else `null`. */
export const voiceNote = (files: unknown) =>
	files_of(files).find((file) => file.mime.startsWith('audio/')) ?? null;

/** The first recipient of a stored sent mailbox item, or `null` when absent. */
export function sentMailHandle(mail: unknown): string | null {
	const recipients = jsonField(mail, 'to');
	if (!isArray(recipients)) return null;
	const address = jsonField(recipients[0], 'address');
	return Predicate.isString(address) && address.trim() !== '' ? address : null;
}

/** A group conversation's member handles (`sys_conversation.kind`/`participants`). */
export function groupParticipantHandles(kind: string | null, participants: unknown): string[] {
	if (kind !== 'group' || !isArray(participants)) return [];
	return participants.flatMap((participant) => {
		const handle = jsonField(participant, 'handle');
		return Predicate.isString(handle) ? [handle] : [];
	});
}
