import { sync } from '@norbital-ai/fuselage';
import { readPayments } from '../../../../integration/kingdee/payments.js';
import { fromSource } from '../../../../integration/kingdee/polling.js';

// fuselage-check:allow sync-unchanged -- Kingdee's months are asked first; the workspace only for the months that moved
export default sync('source_payments', 'kingdee', {
	with: 'kingdee',
	policies: ['kingdee_sync'],
	read: function* ({ cursor, instance }, ctx) {
		return fromSource(yield* readPayments(instance, cursor, ctx), instance);
	}
});
