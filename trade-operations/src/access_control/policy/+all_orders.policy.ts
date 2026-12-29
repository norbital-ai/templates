import { policy } from '@norbital-ai/fuselage';
import { everyRecord } from '../../service/order_review/+service.js';

// Whether people see one another's work is the workspace's to decide, and may change: a team holding this reads
// everything in full, prices included; take it off the team and its members are back to what their own role reads.
// Commission is pay: it stays with whom it belongs to, their managers and Finance. Analysis is the managers' app.
export default policy({
	description:
		'Every order and ledger in full, read-only, whoever owns it. Commission stays personal.',
	capabilities: {
		apps: [
			'dashboard',
			'sales',
			'purchasing',
			'logistics',
			'finance/invoices',
			'finance/credit',
			'partners'
		]
	},
	grants: everyRecord
});
