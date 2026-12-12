import { policy } from '@norbital-ai/fuselage';

// Retain the old team identifier without a second path to group-wide payroll.
export default policy({
	description: 'Retired management role. Access requires an explicit current team.',
	grants: {}
});
