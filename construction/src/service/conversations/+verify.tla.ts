// Direct-import formal verification of conversation handle matching, mail parsing, and attachment extraction.
import {
	extractStoredAttachments,
	groupParticipantHandles,
	jsonField,
	matchContact,
	normalizeHandleKey,
	sentMailHandle,
	voiceNote
} from './+service.ts';

type HandleKind = 'email' | 'whatsapp' | 'group_jid' | 'dup_email' | 'blank';
type ConvKind = 'direct' | 'group';
type FileCase = 'audio' | 'pdf_only' | 'oversized_audio';

let handleKind: HandleKind = 'email';
let convKind: ConvKind = 'group';
let fileCase: FileCase = 'audio';

export function setHandleKind(next: HandleKind) {
	handleKind = next;
}

export function setConvKind(next: ConvKind) {
	convKind = next;
}

export function setFileCase(next: FileCase) {
	fileCase = next;
}

const CONTACTS = [
	{ id: 'c1', email_key: 'alice@site.sg', phone_key: '6581234501' },
	{ id: 'c2', email_key: 'dup@site.sg', phone_key: null },
	{ id: 'c3', email_key: 'dup@site.sg', phone_key: null }
] as const;

/** Handle normalization, unique-match contact resolution, mail headers, participants, and audio voice notes hold across all variants. */
export function conversationHelpersSound() {
	const rawHandle =
		handleKind === 'email'
			? 'Alice <ALICE@site.sg>'
			: handleKind === 'whatsapp'
				? 'whatsapp:+65 8123-4501'
				: handleKind === 'group_jid'
					? '120363@g.us'
					: handleKind === 'dup_email'
						? 'dup@site.sg'
						: '   ';

	const key = normalizeHandleKey(rawHandle);
	const matched = matchContact(rawHandle, CONTACTS);
	if (handleKind === 'email' && (key !== 'alice@site.sg' || matched?.id !== 'c1')) return false;
	if (handleKind === 'whatsapp' && (key !== '6581234501' || matched?.id !== 'c1')) return false;
	if (handleKind === 'group_jid' && (key !== null || matched !== null)) return false;
	if (handleKind === 'dup_email' && (key !== 'dup@site.sg' || matched !== null)) return false;
	if (handleKind === 'blank' && (key !== null || matched !== null)) return false;

	const mail =
		handleKind === 'blank' ? { to: [{ address: '  ' }] } : { to: [{ address: 'pm@site.sg' }] };
	const recipient = sentMailHandle(mail);
	if (handleKind === 'blank' ? recipient !== null : recipient !== 'pm@site.sg') return false;
	if (jsonField(mail, 'to') === undefined || jsonField(null, 'to') !== undefined) return false;

	const handles = groupParticipantHandles(convKind, [
		{ handle: '6581234501@s.whatsapp.net' },
		{ handle: 42 }
	]);
	if (
		convKind === 'group' &&
		(handles.length !== 1 || handles[0] !== '6581234501@s.whatsapp.net')
	) {
		return false;
	}
	if (convKind === 'direct' && handles.length !== 0) return false;

	const rawFiles =
		fileCase === 'audio'
			? [
					{ id: 'f1', name: 'plan.pdf', mime: 'application/pdf', bytes: 1024 },
					{ id: 'f2', name: 'note.ogg', mime: 'audio/ogg', bytes: 2048 }
				]
			: fileCase === 'pdf_only'
				? [{ id: 'f1', name: 'plan.pdf', mime: 'application/pdf', bytes: 1024 }]
				: [{ id: 'f3', name: 'huge.ogg', mime: 'audio/ogg', bytes: 25 * 1024 * 1024 }];

	const extracted = extractStoredAttachments(rawFiles);
	const note = voiceNote(rawFiles);
	if (fileCase === 'audio') return extracted.length === 2 && note?.id === 'f2';
	if (fileCase === 'pdf_only') return extracted.length === 1 && note === null;
	return extracted.length === 0 && note === null;
}
