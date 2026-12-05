import { fromSource } from '../../../../integration/kingdee/polling.js';
import { readTransactions } from '../../../../integration/kingdee/order-source.js';
import { sync } from '@norbital-ai/fuselage';

export default sync('transactions', 'kingdee', {
	with: 'kingdee',
	policies: ['kingdee_sync'],
	every: '10min',
	read: function* ({ cursor, instance, local_unchanged }, ctx) {
		return fromSource(yield* readTransactions(instance, cursor, ctx, local_unchanged), instance);
	}
});
