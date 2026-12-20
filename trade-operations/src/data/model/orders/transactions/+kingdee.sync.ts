import { sync } from '@norbital-ai/fuselage';
import { readDocuments } from '../../../../integration/kingdee/documents.js';
import { fromSource } from '../../../../integration/kingdee/polling.js';

export default sync('transactions', 'kingdee', {
	with: 'kingdee',
	policies: ['kingdee_sync'],
	every: '5min',
	read: function* ({ cursor, instance }, ctx) {
		return fromSource(yield* readDocuments(instance, cursor, ctx), instance);
	}
});
