import { policy } from '@norbital-ai/fuselage';
import { READ_ALL } from '../../service/policy_grants/+service.js';

export default policy({
	audience: 'member',
	extends: ['employee'],
	description:
		'L1 read-only oversight of all companies, including confidential payroll and obligations. No decisions, and no automation start but the call the leave form asks, which changes nothing.',
	grants: READ_ALL
});
