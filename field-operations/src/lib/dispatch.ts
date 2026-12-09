import { id_of, type Id } from '@norbital-ai/fuselage';
import * as Schema from 'effect/Schema';
/**
 * The keys a contractor's email or phone number matches a member by: a lower-cased email, or the phone's digits with
 * and without Singapore's 65 (an 8-digit local number and its +65 form are one member, as `sys_user.phone_key` stores
 * whichever was entered).
 */
const contactKeys = (contact: string | null | undefined): readonly string[] => {
	const value = contact?.trim() ?? '';
	if (value === '') return [];
	if (value.includes('@')) return [value.toLowerCase()];
	const digits = value.replace(/\D/g, '');
	if (digits.length === 8) return [digits, `65${digits}`];
	if (digits.length === 10 && digits.startsWith('65')) return [digits, digits.slice(2)];
	return digits === '' ? [] : [digits];
};
/** The member a contact names, by `contactKeys`; none when no member or more than one matches. */
export const memberByContact = <I extends string>(
	members: readonly {
		readonly id: I;
		readonly email: string | null;
		readonly phone: string | null;
	}[],
	contact: string | null | undefined
): I | null => {
	const keys = new Set(contactKeys(contact));
	if (keys.size === 0) return null;
	const found = members.filter((member) =>
		[...contactKeys(member.email), ...contactKeys(member.phone)].some((key) => keys.has(key))
	);
	const [only, ...rest] = found;
	return only !== undefined && rest.length === 0 ? only.id : null;
};
/** A WhatsApp identity: a phone number's JID, or a group, linked-device, broadcast or channel one. */
const JID = /@(?:s\.whatsapp\.net|c\.us|g\.us|lid|broadcast|newsletter)$/;
/** A member id, whole: what a sender filed by a member names (an email that merely starts with one is an email). */
const MEMBER_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isMemberId = Schema.is(id_of('sys_user'));
/** The number a phone's JID carries. */
const jidPhone = (sender: string) => /^(\d+)@(?:s\.whatsapp\.net|c\.us)$/.exec(sender)?.[1];
/**
 * The members a set of senders or contacts may name, as a `sys_user` predicate (`where`): by member id, lower-cased
 * email or phone digits (`contactKeys`, matched against `phone_key`), so a reader loads only those members and never the
 * whole directory; `ids` alone for a reader of the name-only `directory` output. `null` when none can name a member.
 */
export const memberKeys = (values: readonly (string | null | undefined)[]) => {
	const ids = new Set<Id<'sys_user'>>();
	const emails = new Set<string>();
	const phones = new Set<string>();
	for (const value of values) {
		if (value == null) continue;
		if (MEMBER_ID.test(value) && isMemberId(value)) ids.add(value);
		else
			for (const key of contactKeys(jidPhone(value) ?? value))
				(key.includes('@') ? emails : phones).add(key);
	}
	if (ids.size + emails.size + phones.size === 0) return null;
	return {
		ids: [...ids],
		where: {
			or: [
				{ id: { in: [...ids] } },
				{ email: { in: [...emails] } },
				{ phone_key: { in: [...phones] } }
			]
		}
	};
};
/**
 * Who a message or photo came from, as a person reads it: the member it names (by member id, or by the phone or email
 * it carries, `contactKeys`), else an unmatched phone JID's number, else the provider's display name. Another JID or a
 * member id nobody reads is no name: `null`.
 */
export const senderName = (
	sender: string,
	members: readonly {
		readonly id: string;
		readonly name: string;
		readonly email: string | null;
		readonly phone: string | null;
	}[]
): string | null => {
	const phone = jidPhone(sender);
	const id = members.some((m) => m.id === sender)
		? sender
		: memberByContact(members, phone ?? sender);
	const member = members.find((m) => m.id === id);
	if (member !== undefined) return member.name;
	if (phone !== undefined) return `+${phone}`;
	return JID.test(sender) || MEMBER_ID.test(sender) ? null : sender;
};
