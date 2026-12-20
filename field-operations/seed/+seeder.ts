import { seeder } from '@norbital-ai/fuselage';

/** The demo's private rows, which no release carries. */
export default seeder({
	bank: { tree: 'field-operations', start: ['review_job_assignment_suspicion'] }
});
