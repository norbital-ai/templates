import { sync } from '@norbital-ai/fuselage';
import { fromSource } from '../../../integration/kingdee/polling.js';
import { readPurchaseListing } from '../../../integration/kingdee/purchase-listing.js';

export default sync('source_purchase_orders', 'kingdee', {
	with: 'kingdee',
	policies: ['kingdee_sync'],
	every: '10min',
	read: function* ({ instance, cursor, local_unchanged }, ctx) {
		return fromSource(yield* readPurchaseListing(instance, cursor, ctx, local_unchanged), instance);
	}
});
