import { policy } from '@norbital-ai/fuselage';
import { READ_ALL, HR_OPERATIONS, CONFIGURATION, PAYROLL_STARTS } from './grants.js';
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
