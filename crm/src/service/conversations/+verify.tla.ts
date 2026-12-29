// Direct-import formal verification of CRM `src/service/conversations/+service.ts`.
// Proves handle-key routing across all 5 channels, ambiguity rejection (two matching contacts -> null),
// media placeholder stripping, sent-mail recipient extraction, and group-only participant extraction.
import {
	groupParticipantHandles,
	holdsContactKey,
	jsonField,
	matchContactByKey,
	sentMailHandle,
	wordsOf,
	type KeyedContact
} from './+service.js';

type ChannelKey = 'slack' | 'discord' | 'telegram' | 'email' | 'phone';
type Duplicate = boolean;

let channelKey: ChannelKey = 'email';
let duplicate: Duplicate = false;

export function setConversationCase(c: ChannelKey, dup: Duplicate) {
	channelKey = c;
	duplicate = dup;
}

const KEY_VALUE: Readonly<Record<ChannelKey, string>> = {
	slack: 'slack:U123',
	discord: 'discord:D123',
	telegram: '@alice',
	email: 'alice@acme.example',
	phone: '6591234567'
};

/** Contact key matching is unambiguous across all 5 transports; text & JSON helpers are total and safe. */
export function conversationHelpersSound() {
	const c1: KeyedContact & { readonly id: string } = {
		id: 'ct1',
		email_key: 'alice@acme.example',
		phone_key: '6591234567',
		telegram_key: '@alice',
		slack_key: 'slack:U123',
		discord_key: 'discord:D123'
	};
	const c2: KeyedContact & { readonly id: string } = { ...c1, id: 'ct2' };
	const key = KEY_VALUE[channelKey];

	if (!holdsContactKey(c1, key)) return false;
	const contacts = duplicate ? [c1, c2] : [c1];
	const matched = matchContactByKey(key, contacts);
	if (duplicate && matched !== null) return false;
	if (!duplicate && matched?.id !== 'ct1') return false;
	if (matchContactByKey(null, contacts) !== null) return false;

	if (wordsOf('[Audio]') !== '' || wordsOf('[Document: pdf]') !== '') return false;
	if (wordsOf('Hello') !== 'Hello' || wordsOf(null) !== '') return false;

	if (jsonField({ a: 1 }, 'a') !== 1 || jsonField(null, 'a') !== undefined) return false;
	if (sentMailHandle({ to: [{ address: 'bob@acme.example' }] }) !== 'bob@acme.example')
		return false;
	if (sentMailHandle(null) !== '') return false;

	const group = groupParticipantHandles('group', [
		{ handle: 'a' },
		{ handle: 42 },
		{ handle: 'b' }
	]);
	const direct = groupParticipantHandles('direct', [{ handle: 'a' }]);
	return group.length === 2 && direct.length === 0;
}
