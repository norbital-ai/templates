import { id_of, type Id } from '@norbital-ai/fuselage';
import * as Schema from 'effect/Schema';

export const contactKeys = (contact: string | null | undefined): readonly string[] => {
	const value = contact?.trim() ?? '';
	if (value === '') return [];
	if (value.includes('@')) return [value.toLowerCase()];
	const digits = value.replace(/\D/g, '');
	if (digits.length === 8) return [digits, `65${digits}`];
	if (digits.length === 10 && digits.startsWith('65')) return [digits, digits.slice(2)];
	return digits === '' ? [] : [digits];
};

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
const MEMBER_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isMemberId = Schema.is(id_of('sys_user'));
const jidPhone = (sender: string) => /^(\d+)@(?:s\.whatsapp\.net|c\.us)$/.exec(sender)?.[1];

export const senderMemberId = <I extends string>(
	sender: string | null | undefined,
	members: readonly {
		readonly id: I;
		readonly email: string | null;
		readonly phone: string | null;
	}[]
): I | null => {
	if (sender == null || sender.trim() === '') return null;
	const direct = members.find((m) => m.id === sender);
	if (direct !== undefined) return direct.id;
	const phone = jidPhone(sender);
	return memberByContact(members, phone ?? sender);
};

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

export const senderName = (
	sender: string,
	members: readonly {
		readonly id: string;
		readonly name: string;
		readonly email: string | null;
		readonly phone: string | null;
	}[]
): string | null => {
	const id = senderMemberId(sender, members);
	const member = id === null ? undefined : members.find((m) => m.id === id);
	if (member !== undefined) return member.name;
	const phone = jidPhone(sender);
	if (phone !== undefined) return `+${phone}`;
	return JID.test(sender) || MEMBER_ID.test(sender) ? null : sender;
};

export const isController = (viewer: {
	readonly actor?: { readonly kind: string; readonly admin?: boolean } | null;
	readonly policies: readonly string[];
}): boolean =>
	(viewer.actor?.kind === 'member' && viewer.actor.admin === true) ||
	viewer.policies.includes('field_ops_controller');
