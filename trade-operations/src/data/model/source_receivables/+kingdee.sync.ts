import { sync } from '@norbital-ai/fuselage';
import { fromSource } from '../../../integration/kingdee/polling.js';
import { readReceivables } from '../../../integration/kingdee/receivables.js';

export default sync('source_receivables', 'kingdee', {
	with: 'kingdee',
	policies: ['kingdee_sync'],
	every: '10min',
	read: function* ({ instance, cursor, local_unchanged }, ctx) {
		return fromSource(yield* readReceivables(instance, cursor, ctx, local_unchanged), instance);
	}
});
