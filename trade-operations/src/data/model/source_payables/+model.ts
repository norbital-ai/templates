import { model } from '@norbital-ai/fuselage';
import { payableAccruals, payableEntries } from '../../../lib/payables.js';

export default model('source_payables', {
	description: 'models.source_payables.description',
	record_label: 'record.source.name',
	fields: {
		source: { kind: 'ref', to: 'sys_integration', where: { integration: { eq: 'kingdee' } } },
		shard: { kind: 'int', default: 0 },
		shard_count: { kind: 'int', min: 1, default: 1 },
		currency: { kind: 'currency' },
		observed_at: { kind: 'instant' },
		entries: { kind: 'json', shape: payableEntries },
		accruals: { kind: 'json', optional: true, shape: payableAccruals },
		recent_since: { kind: 'date', optional: true },
		recent_entries: { kind: 'json', optional: true, shape: payableEntries }
	},
	outputs: { default: { fields: 'all', source: { fields: ['name'] } } },
	constraints: { one_per_source: { unique: ['source', 'shard'], import_key: true } },
	create: { fields: 'all' },
	update: { fields: 'all' }
});
