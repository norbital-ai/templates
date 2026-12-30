import { policy } from '@norbital-ai/fuselage';
import { CONFIGURATION, NON_CONFIDENTIAL_ENTITY } from '../../service/policy_grants/+service.js';
import { scopedHrGrants } from '../../service/policy_grants/io.js';

const { work_event: _entityScoped, ...LAW_CONFIGURATION } = CONFIGURATION;

export default policy({
	audience: 'member',
	extends: ['employee'],
	description:
		'Authorised HR source, configuration and payroll operations across non-confidential entities only. Confidential entities are restricted exclusively to HR Manager, explicitly assigned entity HR, and Admin, with read-only oversight by L1. Creating runs is direct; closing one requires approval.',
	grants: {
		...scopedHrGrants(NON_CONFIDENTIAL_ENTITY, 'non_confidential'),
		...LAW_CONFIGURATION
	}
});
