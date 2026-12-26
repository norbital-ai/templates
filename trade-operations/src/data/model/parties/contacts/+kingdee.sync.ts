import { sync } from '@norbital-ai/fuselage';
import {
	columns,
	readSource,
	sanitizeEmail,
	sanitizePhone,
	SourceRowInvalid
} from '../../../../integration/kingdee/polling.js';
import { checked } from '../../../../integration/kingdee/order-source.js';
import { bindings } from '../../../../integration/kingdee/source-bindings.js';

// The one contact a Kingdee customer or supplier master keeps is its party's primary contact; a blank one removes it.
// Other contacts are local: the write acknowledges them without reaching Kingdee.
// fuselage-check:allow sync-unchanged -- Kingdee's changed contacts are read first; the workspace only for the parties they name
export default sync('contacts', 'kingdee', {
	with: 'kingdee',
	policies: ['kingdee_sync'],
	read: function* ({ cursor, instance }, ctx) {
		const page = yield* readSource(bindings.contacts, cursor, ctx, (row) => row);
		const externalCodes = yield* checked(() =>
			page.rows
				.filter((row) => columns(row).text('name', null) !== null)
				.map((row) => columns(row).text('external_code'))
		);
		const parties = externalCodes.length
			? yield* ctx.query.parties({
					name: 'default',
					where: {
						source: { eq: instance },
						external_code: { in: externalCodes }
					},
					// a party is unique by its code
					limit: externalCodes.length
				})
			: { rows: [] };
		const rows = yield* checked(() =>
			page.rows.map((row) => {
				const r = columns(row);
				const name = r.text('name', null);
				if (name === null) return { $id: row.$id, $deleted: true as const };
				const party = parties.rows.find((p) => p.external_code === r.text('external_code'));
				if (!party)
					throw new SourceRowInvalid({
						column: '$row',
						reason: 'A Kingdee contact requires its synced party'
					});
				return {
					$id: row.$id,
					party: party.id,
					name,
					phone: sanitizePhone(r.text('phone', null)),
					email: sanitizeEmail(r.text('email', null)),
					primary: true
				};
			})
		);
		return { ...page, rows };
	},
	// contacts added here stay here; members never edit the Kingdee contact (their policies refuse it)
	write: function* (changes) {
		return changes.map(() => null);
	}
});
