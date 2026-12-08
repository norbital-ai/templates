import { policy } from '@norbital-ai/fuselage';
import { NON_CONFIDENTIAL_ENTITY, scopedReadGrants } from './grants.js';
export default policy({
	description:
		'L1 management read-only visibility across non-confidential HR controller modules plus approval of employee leave/claims and payroll payment requests. Confidential entities are strictly hidden.',
	capabilities: { apps: ['hr_controller', 'hr_employee', 'work'] },
	grants: scopedReadGrants(NON_CONFIDENTIAL_ENTITY)
});
