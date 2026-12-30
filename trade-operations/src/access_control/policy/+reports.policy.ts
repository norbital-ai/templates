import { policy } from '@norbital-ai/fuselage';
import { everyRecord } from '../../service/order_review/+service.js';

// Automations run as the system, where nobody's team exists, so they cannot borrow `manager`: a manager's sales
// orders are scoped to their team. This grants the same reads with no one to scope them to.
export default policy({
	audience: 'system',
	description:
		'What the aging reports and the daily checks read: every order and ledger, whoever owns it.',
	grants: {
		...everyRecord,
		sys_team: { read: true },
		approval_request: { read: true },
		commission_runs: { read: true },
		commission_closings: { read: true },
		commission_statements: { read: true },
		commission_lines: { read: true },
		commission_overrides: { read: true },
		user_profiles: { read: true }
	}
});
