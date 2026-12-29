import { policy } from '@norbital-ai/fuselage';
import { CONFIGURATION, PAYROLL_STARTS, READ_ALL } from '../../service/policy_grants/+service.js';
import { HR_OPERATIONS } from '../../service/policy_grants/io.js';
export default policy({
	description:
		'Authorised HR source, configuration and payroll operations through guarded native workflows.',
	capabilities: { apps: ['hr_controller', 'hr_employee', 'work'], automations: PAYROLL_STARTS },
	grants: {
		...READ_ALL,
		...HR_OPERATIONS,
		...CONFIGURATION,
		loan_catalog_entry: { ...HR_OPERATIONS.loan_catalog_entry, create: {} }
	}
});
