import { policy } from '@norbital-ai/fuselage';
import { READ_ALL, HR_OPERATIONS } from './grants.js';
export default policy({
	description:
		'Canonical payroll, recognition, settlement and draft-lock operations. This policy is held only by declared system automations.',
	grants: {
		...READ_ALL,
		...HR_OPERATIONS,
		payroll_run: {
			outputs: { default: {} },
			create: {},
			update: { moves: 'all' },
			delete: {}
		},
		pay_amendment: {
			outputs: { default: {} },
			delete: {}
		},
		payslip: { outputs: { default: {} }, create: {} },
		employee_balance: { outputs: { default: {} }, create: {}, update: {} },
		ledger_entry: { outputs: { default: {} }, create: {} }
	}
});
