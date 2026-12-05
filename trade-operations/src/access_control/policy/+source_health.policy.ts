import { policy } from '@norbital-ai/fuselage';

export default policy({
	description: 'Lets the ledger health check notify active workspace administrators.',
	grants: {
		sys_integration: { read: { where: { integration: { eq: 'kingdee' } } } },
		sys_user: { read: true }
	}
});
