import { sync } from '@norbital-ai/fuselage';
import { fromSource } from '../../../../integration/kingdee/polling.js';
import { readStockDays } from '../../../../integration/kingdee/stock-days.js';

export default sync('stock_balance_history', 'days', {
	with: 'kingdee',
	// a page shows a day only once a read made after its end has completed
	report_observation: true,
	policies: ['kingdee_sync'],
	// with the stock now (`stock_snapshots`), so that no day waits longer than another for what has moved
	every: '5min',
	read: function* ({ instance, cursor, local_unchanged }, ctx) {
		return fromSource(yield* readStockDays(instance, cursor, ctx, local_unchanged), instance);
	}
});
