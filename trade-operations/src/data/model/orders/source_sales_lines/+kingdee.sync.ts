import { sync } from '@norbital-ai/fuselage';
import { fromSource } from '../../../../integration/kingdee/polling.js';
import { readSalesFactSource } from '../../../../integration/kingdee/financial-source.js';

export default sync('source_sales_lines', 'kingdee', {
	with: 'kingdee',
	policies: ['kingdee_sync'],
	// Match the cadence of invoices and receipts used by the commission board.
	every: '5min',
	read: function* ({ cursor, instance, local_unchanged }, ctx) {
		return fromSource(yield* readSalesFactSource(instance, cursor, ctx, local_unchanged), instance);
	}
});
