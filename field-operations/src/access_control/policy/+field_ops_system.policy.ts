import { policy } from '@norbital-ai/fuselage';

export default policy({
	audience: 'system',
	description:
		'System access for work order import, contractor linking, and site handover automations.',
	grants: {
		sites: { read: true, create: {} },
		job_assignments: {
			read: true,
			create: {},
			update: { fields: ['assignee_user_id'] }
		},
		photo_evidence: { read: true },
		sys_user: { read: true }
	}
});
