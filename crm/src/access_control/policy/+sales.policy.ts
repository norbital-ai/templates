import { policy } from '@norbital-ai/fuselage';

export default policy({
	audience: 'member',
	extends: ['crm'],
	description:
		'Personal connections, private calendar entries, and the CRM apps and automations for sales users.',
	grants: {
		calendar_entries: {
			read: { where: { source_user: { eq: { var: 'actor.id' } } } }
		}
	}
});
