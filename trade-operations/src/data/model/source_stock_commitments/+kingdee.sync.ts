import { sync } from '@norbital-ai/fuselage';
import { fromSource } from '../../../integration/kingdee/polling.js';
import { readStockCommitments } from '../../../integration/kingdee/stock-commitments.js';

export default sync('source_stock_commitments', 'kingdee', {
	with: 'kingdee',
	report_observation: true,
	policies: ['kingdee_sync'],
	every: '5min',
	read: function* ({ instance, cursor, local_unchanged }, ctx) {
		return fromSource(
			yield* readStockCommitments(instance, cursor, ctx, local_unchanged),
			instance
		);
	}
});
