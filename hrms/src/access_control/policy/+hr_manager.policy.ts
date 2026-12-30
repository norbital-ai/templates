import { policy } from '@norbital-ai/fuselage';
import { CONFIGURATION, READ_ALL } from '../../service/policy_grants/+service.js';
import { HR_OPERATIONS } from '../../service/policy_grants/io.js';
export default policy({
	audience: 'member',
	description:
		'Authorised HR source, configuration and payroll operations through guarded native workflows.',
	grants: {
		...READ_ALL,
		...HR_OPERATIONS,
		...CONFIGURATION,
		loan_catalog_entry: { ...HR_OPERATIONS.loan_catalog_entry, create: {} }
	}
});
