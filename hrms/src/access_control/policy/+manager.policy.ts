import { policy } from '@norbital-ai/fuselage';
import { READ_ALL } from '../../service/policy_grants/+service.js';

export default policy({
	description:
		'L1 read-only oversight of all companies, including confidential payroll and obligations. No decisions, and no automation start but the call the leave form asks, which changes nothing.',
	// the call answers what this policy already reads: anyone's leave
	capabilities: { apps: ['hr_controller', 'work'], automations: ['leave_days'] },
	grants: READ_ALL
});
