import { policy } from '@norbital-ai/fuselage';
import { ASSIGNED_NON_CONFIDENTIAL_ENTITY, PAYROLL_STARTS, scopedHrGrants } from './grants.js';

export default policy({
	description:
		'Entity-scoped HR controller: reads and operates strictly on non-confidential legal entities explicitly assigned to this user via entity_hr_controller. Cannot view or modify confidential or unassigned entities, cannot create new entities, and cannot alter controller assignments.',
	capabilities: { apps: ['hr_controller', 'hr_employee', 'work'], automations: PAYROLL_STARTS },
	grants: scopedHrGrants(ASSIGNED_NON_CONFIDENTIAL_ENTITY, 'assigned', { allowEntityCreate: false })
});
