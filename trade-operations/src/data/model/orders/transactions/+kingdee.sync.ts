import { sync } from '@norbital-ai/fuselage';
import { readDocuments } from '../../../../integration/kingdee/documents.js';
import { fromSource } from '../../../../integration/kingdee/polling.js';

// fuselage-check:allow sync-unchanged -- Kingdee's months are asked first; the workspace only for the months that moved
export default sync('transactions', 'kingdee', {
	with: 'kingdee',
	policies: ['kingdee_sync'],
	read: function* ({ cursor, instance }, ctx) {
		return fromSource(yield* readDocuments(instance, cursor, ctx), instance);
	}
});
