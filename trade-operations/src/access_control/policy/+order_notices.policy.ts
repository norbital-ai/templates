import { policy } from '@norbital-ai/fuselage';

export default policy({
	description:
		'Lets the order notices keep what was done to orders until it is told, and find who to tell.',
	grants: {
		sys_user: { read: true },
		sys_team: { read: true },
		order_changes: { read: true, create: {}, delete: {} },
		approval_request: { read: true }
	}
});
