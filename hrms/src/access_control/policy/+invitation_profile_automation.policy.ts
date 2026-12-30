import { policy } from '@norbital-ai/fuselage';

export default policy({
	audience: 'system',
	description: 'Create employee profiles for staff invitations and link them when members join.',
	grants: {
		sys_invitation: { queries: { default: {} } },
		sys_user: { queries: { default: {} } },
		employee_profile: {
			queries: { default: {} },
			create: {
				fields: ['name', 'email', 'phone', 'invitation_id', 'user_id']
			},
			update: { fields: ['invitation_id', 'user_id'] }
		}
	}
});
