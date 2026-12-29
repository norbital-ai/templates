// Direct-import formal verification of contact key normalization, unambiguous member resolution, and controller authority.
import {
	contactKeys,
	isController,
	memberByContact,
	partitionMemberKeys,
	senderMemberId,
	senderName
} from './+service.ts';

type ContactProbe = 'sg_phone' | 'whatsapp_jid' | 'ambiguous_phone' | 'uuid_member' | 'group_jid';
type RoleProbe = 'admin' | 'controller_policy' | 'contractor';

let contactProbe: ContactProbe = 'sg_phone';
let roleProbe: RoleProbe = 'admin';

export function setDispatchCase(cp: ContactProbe, rp: RoleProbe) {
	contactProbe = cp;
	roleProbe = rp;
}

const UUID_1 = '11111111-1111-1111-1111-111111111111';
const UUID_2 = '22222222-2222-2222-2222-222222222222';

/** Contact matching resolves unique members, refuses ambiguous matches, formats JIDs safely, and enforces controller roles. */
export function dispatchResolutionAndAuthoritySound() {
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
		if (memberByContact(members, '91234567') !== UUID_1) return false;
	} else if (contactProbe === 'whatsapp_jid') {
		if (senderMemberId('6591234567@s.whatsapp.net', members) !== UUID_1) return false;
		if (senderName('6591234567@s.whatsapp.net', members) !== 'Ali') return false;
	} else if (contactProbe === 'ambiguous_phone') {
		if (memberByContact(members, '91234567') !== null) return false;
	} else if (contactProbe === 'uuid_member') {
		if (senderMemberId(UUID_1, members) !== UUID_1) return false;
		if (senderName(UUID_2, members) !== null) return false;
	} else {
		if (senderName('12345@g.us', members) !== null) return false;
	}

	const controller =
		roleProbe === 'admin'
			? isController({ actor: { kind: 'member', admin: true }, policies: [] })
			: roleProbe === 'controller_policy'
				? isController({
						actor: { kind: 'member', admin: false },
						policies: ['field_ops_controller']
					})
				: isController({
						actor: { kind: 'member', admin: false },
						policies: ['field_ops_contractor']
					});

	return controller === (roleProbe !== 'contractor');
}
