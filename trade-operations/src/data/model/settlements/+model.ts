import { model } from '@norbital-ai/fuselage';
// Kingdee's settlement methods (结算方式), mirrored read-only: an order's payment terms name one
export default model('settlements', {
	description: 'models.settlements.description',
	record_label: 'record.name',
	fields: {
		external_code: { kind: 'text' },
		code: { kind: 'text' },
		name: { kind: 'text' },
		active: { kind: 'bool', default: true },
		// Workspace-local archive toggle (never touched by Kingdee sync): hides older options from new order pickers while preserving historical orders.
		archived: { kind: 'bool', default: false },
		source_updated_at: { kind: 'instant' },
		source: { kind: 'ref', to: 'sys_integration', where: { integration: { eq: 'kingdee' } } }
	},
	queries: { default: 'all' },
	constraints: { source_code: { unique: ['source', 'external_code'], import_key: true } },
	indexes: { search: { text: ['name', 'code'] } },
	// `archived` is excluded from `create` so Fuselage treats it as workspace-local rather than sync-owned.
	create: { fields: ['external_code', 'code', 'name', 'active', 'source_updated_at', 'source'] },
	update: {
		fields: ['external_code', 'code', 'name', 'active', 'archived', 'source_updated_at', 'source']
	}
});
