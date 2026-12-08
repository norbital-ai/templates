import { policy } from '@norbital-ai/fuselage';
import { SCHEDULE_READ_GRANTS } from './grants.js';
export default policy({
	description:
		'Review native leave, claim, and schedule approvals and read own-entity scheduling boards. Zero access to HR Controller, other employees’ profiles, salaries, or payroll.',
	capabilities: { apps: ['hr_employee', 'team_schedule'] },
	grants: SCHEDULE_READ_GRANTS
});
