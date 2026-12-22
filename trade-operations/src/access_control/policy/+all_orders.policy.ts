import { policy } from '@norbital-ai/fuselage';
import { everyRecord } from '../../lib/every-record.js';

// Whether people see one another's work is the workspace's to decide, and may change: a team holding this reads
// everything in full, prices and Analysis included; take it off the team and its members are back to what their own
// role reads. Commission is pay: it stays with whom it belongs to, their managers and Finance.
export default policy({
	description:
		'Every order and ledger in full, read-only, whoever owns it, and every report. Commission stays personal.',
	capabilities: { apps: ['operations'] },
	grants: everyRecord
});
