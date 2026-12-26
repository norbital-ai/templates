import { sync } from '@norbital-ai/fuselage';
import {
	columns,
	readSource,
	fromSource,
	sanitizePhone
} from '../../../integration/kingdee/polling.js';
import { bindings } from '../../../integration/kingdee/source-bindings.js';
import { preserveSource } from '../../../integration/kingdee/reconciliation.js';

// fuselage-check:allow sync-unchanged -- Kingdee's own listing is asked first; the workspace only as a listing that moved ends
export default sync('parties', 'kingdee', {
	with: 'kingdee',
	policies: ['kingdee_sync'],
	read: function* ({ cursor, instance }, ctx) {
		const page = yield* readSource(
			bindings.parties,
			cursor,
			ctx,
			(row) => {
				const r = columns(row);
				return {
					external_code: r.text('external_code'),
					source_number: r.text('source_number', null),
					name: r.text('name'),
					kind: r.one('kind', ['customer', 'supplier', 'both']),
					currency: r.currency('currency'),
					active: r.bool('active', true),
					address: r.text('address', null),
					phone: sanitizePhone(r.text('phone', null)),
					source_updated_at: r.instant('source_updated_at')
				};
			},
			preserveSource({ model: 'parties', instance, projection: bindings.parties, ctx })
		);
		return fromSource(page, instance);
	}
});
