import { policy } from '@norbital-ai/fuselage';

/** System access for CRM automations (activity filing, meeting notes, and speaker voice enrolment). */
export default policy({
	audience: 'system',
	extends: ['crm'],
	description: 'System access for CRM activity filing, meeting notes, and voice enrolment.',
	grants: {}
});
