import { policy } from '@norbital-ai/fuselage';

export default policy({
	audience: 'system',
	description:
		'Lets commission be worked out: a month as it stands, and a draft run with what it pays each salesperson.',
	grants: {
		commission_rules: { read: true },
		commission_runs: {
			read: true,
			create: {},
			update: { moves: { status: ['preparing->draft', 'draft->preparing'] } }
		},
		commission_closings: { read: true },
		commission_statements: { read: true },
		commission_lines: { read: true },
		// salespeople's names, which the month's table is made with
		sys_user: { queries: { directory: {} } },
		// and whose Kingdee employee is on an invoice
		user_profiles: { queries: { employees: {} } },
		// and who answers for commission
		sys_team: { read: true }
	}
});
