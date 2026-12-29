import { model } from '@norbital-ai/fuselage';
import {
	purchaseExpenseNotice,
	purchaseOrderEntries
} from '../../../service/purchase_listing/+service.js';

export default model('source_purchase_orders', {
	description: 'models.source_purchase_orders.description',
	record_label: "record.source.name + ' · ' + record.period",
	fields: {
		source: { kind: 'ref', to: 'sys_integration', where: { integration: { eq: 'kingdee' } } },
		// YYYY-MM order month
		period: { kind: 'text' },
		currency: { kind: 'currency' },
		observed_at: { kind: 'instant' },
		entries: { kind: 'json', shape: purchaseOrderEntries },
		expense_notice: { kind: 'json', optional: true, shape: purchaseExpenseNotice }
	},
	queries: { default: { fields: 'all', source: { fields: ['name'] } }, row: { fields: 'all' } },
	constraints: { one_per_period: { unique: ['source', 'period'], import_key: true } },
	create: { fields: 'all' },
	update: { fields: 'all' }
});
