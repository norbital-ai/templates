import { policy } from '@norbital-ai/fuselage';
import { ASSIGNED_ENTITY, SCOPED_STARTS } from '../../service/policy_grants/+service.js';
import { scopedHrGrants } from '../../service/policy_grants/io.js';

export default policy({
	description:
		'Entity-scoped HR controller: reads and operates strictly on legal entities explicitly assigned to this user via entity_hr_controller. Cannot view or modify unassigned entities, cannot create new entities, and cannot alter controller assignments.',
	capabilities: { apps: ['hr_controller', 'hr_employee', 'work'], automations: SCOPED_STARTS },
	grants: scopedHrGrants(ASSIGNED_ENTITY, 'assigned')
});
