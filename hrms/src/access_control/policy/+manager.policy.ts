import { policy } from '@norbital-ai/fuselage';
import { READ_ALL } from './grants.js';

export default policy({
	description:
		'L1 read-only oversight of all companies, including confidential payroll and obligations. No automation starts or decisions.',
	capabilities: { apps: ['hr_controller', 'work'] },
	grants: READ_ALL
});
