import { sync } from '@norbital-ai/fuselage';
import { restoreTempCreditBump } from '../../../integration/kingdee/credit-limit-write.js';

// The Kingdee restore a closing one-time bump asks for. The `kingdee` read decides it and records it on the release;
// this write takes it to Kingdee through the outbox (retries, backoff, dead letters), never inside the read.
export default sync('credit_releases', 'kingdee_restore', {
	with: 'kingdee',
	policies: ['kingdee_sync'],
	write: function* (changes, ctx) {
		const acks = [];
		for (const { op, row, changed, instance } of changes) {
			// a release this sync has not written yet arrives as a create: it has no Kingdee mapping here
			if (
				op === 'delete' ||
				row.source !== instance ||
				!row.temp_bump_restore ||
				!changed.includes('temp_bump_restore')
			) {
				acks.push(null);
				continue;
			}
			const written = yield* restoreTempCreditBump(row.temp_bump_restore, ctx);
			acks.push(written ? { id: row.id, $id: row.external_code } : null);
		}
		return acks;
	}
});
