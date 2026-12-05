import { sync } from '@norbital-ai/fuselage';
import { writeCustomerCreditLimit } from '../../../integration/kingdee/credit-limit-write.js';
import {
	columns,
	readSource,
	fromSource,
	sanitizePhone
} from '../../../integration/kingdee/polling.js';
import { bindings } from '../../../integration/kingdee/source-bindings.js';
import { preserveSource } from '../../../integration/kingdee/reconciliation.js';

export default sync('parties', 'kingdee', {
	with: 'kingdee',
	policies: ['kingdee_sync'],
	every: '10min',
	read: function* ({ cursor, instance }, ctx) {
		return fromSource(
			yield* readSource(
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
						region: r.text('region', null),
						address: r.text('address', null),
						phone: sanitizePhone(r.text('phone', null)),
						source_updated_at: r.instant('source_updated_at')
					};
				},
				preserveSource({ model: 'parties', instance, projection: bindings.parties, ctx })
			),
			instance
		);
	},
	write: function* (changes, ctx) {
		const acks = [];
		for (const { op, row, changed, instance } of changes) {
			const limitChanged = changed.includes('credit_limit_target');
			const daysChanged = changed.includes('credit_days_target');
			if (
				op !== 'update' ||
				row.source !== instance ||
				row.kind === 'supplier' ||
				row.currency !== 'CNY' ||
				(!limitChanged && !daysChanged)
			) {
				acks.push(null);
				continue;
			}
			const written = yield* writeCustomerCreditLimit(
				{
					partyCode: row.external_code,
					...(limitChanged ? { limit: row.credit_limit_target } : {}),
					...(daysChanged ? { creditDays: row.credit_days_target } : {})
				},
				ctx
			);
			acks.push(written ? { id: row.id, $id: row.external_code } : null);
		}
		return acks;
	}
});
