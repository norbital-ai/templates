import { sync } from '@norbital-ai/fuselage';
import { fromSource } from '../../../../integration/kingdee/polling.js';
import { readInvoiceAnalysis } from '../../../../integration/kingdee/invoice-analysis.js';

export default sync('source_sales_lines', 'invoice_only', {
	with: 'kingdee',
	policies: ['kingdee_sync'],
	every: '5min',
	read: function* ({ cursor, instance, local_unchanged }, ctx) {
		return fromSource(yield* readInvoiceAnalysis(instance, cursor, ctx, local_unchanged), instance);
	}
});
