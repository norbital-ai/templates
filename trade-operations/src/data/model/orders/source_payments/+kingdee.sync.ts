import { sync } from '@norbital-ai/fuselage';
import { readPayments } from '../../../../integration/kingdee/payments.js';
import { fromSource } from '../../../../integration/kingdee/polling.js';

export default sync('source_payments', 'kingdee', {
	with: 'kingdee',
	policies: ['kingdee_sync'],
	every: '5min',
	read: function* ({ cursor, instance }, ctx) {
		return fromSource(yield* readPayments(instance, cursor, ctx), instance);
	}
});
