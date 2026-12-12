import { model } from '@norbital-ai/fuselage';
import { receivableEntries } from '../../../lib/receivables.js';

export default model('source_receivables', {
	description: 'models.source_receivables.description',
	record_label: 'record.source.name',
	fields: {
		source: { kind: 'ref', to: 'sys_integration', where: { integration: { eq: 'kingdee' } } },
		shard: { kind: 'int', default: 0 },
		shard_count: { kind: 'int', min: 1, default: 1 },
		currency: { kind: 'currency' },
		observed_at: { kind: 'instant' },
		entries: { kind: 'json', shape: receivableEntries },
		recent_since: { kind: 'date', optional: true },
		recent_entries: { kind: 'json', optional: true, shape: receivableEntries }
	},
	outputs: { default: { fields: 'all', source: { fields: ['name'] } } },
	constraints: { one_per_source: { unique: ['source', 'shard'], import_key: true } },
	create: { fields: 'all' },
	update: { fields: 'all' }
});
