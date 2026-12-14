import { policy } from '@norbital-ai/fuselage';
import { CONFIGURATION, NON_CONFIDENTIAL_ENTITY, SCOPED_STARTS, scopedHrGrants } from './grants.js';

const { work_event: _entityScoped, ...LAW_CONFIGURATION } = CONFIGURATION;

export default policy({
	description:
		'Authorised HR source, configuration and payroll operations across non-confidential entities only. Confidential entities are restricted exclusively to HR Manager, explicitly assigned entity HR, and Admin, with read-only oversight by L1. Creating runs is direct; marking a run PAID requires approval.',
	capabilities: { apps: ['hr_controller', 'hr_employee', 'work'], automations: SCOPED_STARTS },
	grants: {
		...scopedHrGrants(NON_CONFIDENTIAL_ENTITY, 'non_confidential', { allowEntityCreate: true }),
		...LAW_CONFIGURATION
	}
});
