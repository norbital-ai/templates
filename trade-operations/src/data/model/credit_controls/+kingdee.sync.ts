import { sync } from '@norbital-ai/fuselage';
import { readCreditControlSource } from '../../../integration/kingdee/credit-source.js';
import { fromSource } from '../../../integration/kingdee/polling.js';

export default sync('credit_controls', 'kingdee', {
	with: 'kingdee',
	report_observation: true,
	policies: ['kingdee_sync'],
	every: '5min',
	read: function* ({ instance, cursor, local_unchanged }, ctx) {
		return fromSource(
			yield* readCreditControlSource(instance, cursor, ctx, local_unchanged),
			instance
		);
	}
});
