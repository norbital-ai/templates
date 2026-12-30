// Direct-import formal verification of contact key normalization and unambiguous member resolution.
import {
	contactKeys,
	memberByContact,
	partitionMemberKeys,
	senderMemberId,
	senderName
} from './+service.ts';

type ContactProbe = 'sg_phone' | 'whatsapp_jid' | 'ambiguous_phone' | 'uuid_member' | 'group_jid';

let contactProbe: ContactProbe = 'sg_phone';

export function setDispatchCase(cp: ContactProbe) {
	contactProbe = cp;
}

const UUID_1 = '11111111-1111-1111-1111-111111111111';
const UUID_2 = '22222222-2222-2222-2222-222222222222';

/** Contact matching resolves unique members, refuses ambiguous matches, and formats JIDs safely. */
export function dispatchResolutionSound() {
	const members =
		contactProbe === 'ambiguous_phone'
			? [
					{ id: UUID_1, name: 'Ali', email: 'ali@example.com', phone: '+65 9123 4567' },
					{ id: UUID_2, name: 'Ben', email: 'ben@example.com', phone: '91234567' }
				]
			: [{ id: UUID_1, name: 'Ali', email: 'ali@example.com', phone: '+65 9123 4567' }];

	const keys = contactKeys('+65 9123 4567');
	if (!keys.includes('91234567') || !keys.includes('6591234567')) return false;

	const partitioned = partitionMemberKeys([UUID_1, 'Ali@Example.com', '6591234567@s.whatsapp.net']);
	if (
		partitioned === null ||
		partitioned.ids[0] !== UUID_1 ||
		partitioned.emails[0] !== 'ali@example.com' ||
		!partitioned.phones.includes('91234567')
	)
		return false;

	if (contactProbe === 'sg_phone') {
		return memberByContact(members, '91234567') === UUID_1;
	}
	if (contactProbe === 'whatsapp_jid') {
		return (
			senderMemberId('6591234567@s.whatsapp.net', members) === UUID_1 &&
			senderName('6591234567@s.whatsapp.net', members) === 'Ali'
		);
	}
	if (contactProbe === 'ambiguous_phone') {
		return memberByContact(members, '91234567') === null;
	}
	if (contactProbe === 'uuid_member') {
		return senderMemberId(UUID_1, members) === UUID_1 && senderName(UUID_2, members) === null;
	}
	return senderName('12345@g.us', members) === null;
}
