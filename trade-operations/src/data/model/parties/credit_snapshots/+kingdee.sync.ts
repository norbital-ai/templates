import { sync } from '@norbital-ai/fuselage';
import { readCreditSource } from '../../../../integration/kingdee/credit-source.js';
import { fromSource } from '../../../../integration/kingdee/polling.js';

export default sync('credit_snapshots', 'kingdee', {
	with: 'kingdee',
	report_observation: true,
	policies: ['kingdee_sync'],
	every: '10min',
	read: function* ({ instance, cursor, local_unchanged }, ctx) {
		return fromSource(yield* readCreditSource(instance, cursor, ctx, local_unchanged), instance);
	}
});
