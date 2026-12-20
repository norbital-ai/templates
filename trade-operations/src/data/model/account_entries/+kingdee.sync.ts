import { sync } from '@norbital-ai/fuselage';
import { readAccounts } from '../../../integration/kingdee/accounts.js';
import { fromSource } from '../../../integration/kingdee/polling.js';

export default sync('account_entries', 'kingdee', {
	with: 'kingdee',
	policies: ['kingdee_sync'],
	every: '10min',
	read: function* ({ instance, cursor, local_unchanged }, ctx) {
		return fromSource(yield* readAccounts(instance, cursor, ctx, local_unchanged), instance);
	}
});
