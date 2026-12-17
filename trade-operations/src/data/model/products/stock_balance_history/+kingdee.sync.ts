import { sync } from '@norbital-ai/fuselage';
import { fromSource } from '../../../../integration/kingdee/polling.js';
import { readStockHistory } from '../../../../integration/kingdee/stock-history.js';

export default sync('stock_balance_history', 'kingdee', {
	with: 'kingdee',
	policies: ['kingdee_sync'],
	read: function* ({ instance, cursor }, ctx) {
		return fromSource(yield* readStockHistory(instance, cursor, ctx), instance);
	}
});
