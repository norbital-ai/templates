import { fromSource } from '../../../../integration/kingdee/polling.js';
import { readOrderAmendments } from '../../../../integration/kingdee/order-amendments.js';
import { sync } from '@norbital-ai/fuselage';

export default sync('order_amendments', 'kingdee', {
	with: 'kingdee',
	policies: ['kingdee_sync'],
	every: '15min',
	read: function* ({ cursor, instance, local_unchanged }, ctx) {
		return fromSource(yield* readOrderAmendments(instance, cursor, ctx, local_unchanged), instance);
	}
});
