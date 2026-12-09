import { policy } from '@norbital-ai/fuselage';
import { OWN_NON_CONFIDENTIAL_ENTITY, scopedReadGrants } from './grants.js';
export default policy({
	description:
		'L1 management of the member’s own company: read-only visibility across its HR controller modules plus approval of its employees’ leave/claims and payroll payment requests. Other and confidential companies are strictly hidden.',
	capabilities: { apps: ['hr_controller', 'hr_employee', 'work'] },
	grants: scopedReadGrants(OWN_NON_CONFIDENTIAL_ENTITY)
});
