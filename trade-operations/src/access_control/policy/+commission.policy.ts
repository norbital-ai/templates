import { policy } from '@norbital-ai/fuselage';

export default policy({
	description: 'Lets a commission run be worked out: a draft, and what it pays each salesperson.',
	grants: {
		commission_runs: {
			read: true,
			create: {},
			update: { moves: { status: ['preparing->draft', 'draft->preparing'] } }
		},
		commission_closings: { read: true },
		commission_statements: { read: true },
		commission_lines: { read: true },
		// salespeople's names, which the month's table is made with
		sys_user: { outputs: { directory: {} } },
		// and whose Kingdee employee is on an invoice
		user_profiles: { outputs: { employees: {} } }
	}
});
