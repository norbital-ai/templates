import { sync } from '@norbital-ai/fuselage';
import { fromSource } from '../../../integration/kingdee/polling.js';
import { readPurchaseReceipts } from '../../../integration/kingdee/purchases.js';

export default sync('source_purchase_lines', 'receipts', {
	with: 'kingdee',
	policies: ['kingdee_sync'],
	every: '5min',
	read: function* ({ instance, cursor, local_unchanged }, ctx) {
		return fromSource(
			yield* readPurchaseReceipts(instance, cursor, ctx, local_unchanged),
			instance
		);
	}
});
