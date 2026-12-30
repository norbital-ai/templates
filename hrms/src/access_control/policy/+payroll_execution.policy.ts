import { policy } from '@norbital-ai/fuselage';
import { READ_ALL } from '../../service/policy_grants/+service.js';
import { HR_OPERATIONS } from '../../service/policy_grants/io.js';
// System jobs do not receive the HR filing archive or the employee's `personal` query.
const {
	tax_filing: _filing,
	tax_certificate: _certificate,
	...jobs
} = { ...READ_ALL, ...HR_OPERATIONS };
export default policy({
	audience: 'system',
	description:
		'Canonical payroll, recognition, settlement and draft-lock operations. This policy is held only by declared system automations.',
	grants: {
		...jobs,
		payroll_run: {
			queries: { default: {} },
			create: {},
			update: { moves: 'all' },
			delete: {}
		},
		payslip: { queries: { default: {} } },
		employee_balance: { queries: { default: {} }, create: {}, update: {} },
		ledger_entry: { queries: { default: {} }, create: {} }
	}
});
