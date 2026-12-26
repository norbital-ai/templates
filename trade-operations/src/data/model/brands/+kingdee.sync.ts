import { sync } from '@norbital-ai/fuselage';
import { columns, readSource, fromSource } from '../../../integration/kingdee/polling.js';
import { bindings } from '../../../integration/kingdee/source-bindings.js';
import { preserveSource } from '../../../integration/kingdee/reconciliation.js';

// fuselage-check:allow sync-unchanged -- Kingdee's own listing is asked first; the workspace only as a listing that moved ends
export default sync('brands', 'kingdee', {
	with: 'kingdee',
	policies: ['kingdee_sync'],
	read: function* ({ cursor, instance }, ctx) {
		return fromSource(
			yield* readSource(
				bindings.brands,
				cursor,
				ctx,
				(row) => {
					const r = columns(row);
					return {
						external_code: r.text('external_code'),
						source_number: r.text('source_number'),
						name: r.text('name'),
						active: r.bool('active', true),
						source_updated_at: r.instant('source_updated_at')
					};
				},
				preserveSource({ model: 'brands', instance, projection: bindings.brands, ctx })
			),
			instance
		);
	}
});
