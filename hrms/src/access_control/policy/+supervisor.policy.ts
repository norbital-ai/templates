import { policy } from '@norbital-ai/fuselage';
export default policy({
	description:
		'Review native leave and claim approvals and read scheduling evidence. Personal payroll remains under employee or HR authority.',
	capabilities: { apps: ['hr_employee'] },
	grants: {}
});
