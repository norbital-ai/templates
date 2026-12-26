import { sync } from '@norbital-ai/fuselage';
import { columns, readSource, fromSource } from '../../../integration/kingdee/polling.js';
import { bindings } from '../../../integration/kingdee/source-bindings.js';
import { preserveSource } from '../../../integration/kingdee/reconciliation.js';

// fuselage-check:allow sync-unchanged -- Kingdee's own listing is asked first; the workspace only as a listing that moved ends
export default sync('warehouses', 'kingdee', {
	with: 'kingdee',
	policies: ['kingdee_sync'],
	read: function* ({ cursor, instance }, ctx) {
		return fromSource(
			yield* readSource(
				bindings.warehouses,
				cursor,
				ctx,
				(row) => {
					const r = columns(row);
					const group_code = r.text('group_code', null);
					return {
						external_code: r.text('external_code'),
						source_number: r.text('source_number', null),
						name: r.text('name'),
						address: r.text('address', null),
						group_code,
						group_name: r.text('group_name', null) ?? group_code,
						active: r.bool('active', true) && group_code !== null,
						source_updated_at: r.instant('source_updated_at')
					};
				},
				preserveSource({
					model: 'warehouses',
					instance,
					projection: bindings.warehouses,
					ctx
				})
			),
			instance
		);
	}
});
