import { model } from '@norbital-ai/fuselage';

// Workspace-maintained logistics carriers / transport fleets (物流公司/运输车队), selectable on SO and PO.
export default model('logistics_carriers', {
	description: 'models.logistics_carriers.description',
	record_label: 'record.name',
	fields: {
		name: { kind: 'text' },
		active: { kind: 'bool', default: true },
		notes: { kind: 'text', optional: true }
	},
	queries: { default: 'all' },
	constraints: { unique_name: { unique: ['name'], import_key: true } },
	indexes: { search: { text: ['name'] } },
	create: {
		fields: ['name', 'active', 'notes'],
		transform: function* (changes, ctx) {
			for (const [row, { after }] of changes.entries()) {
				if (!after.name.trim())
					return yield* ctx.refuse('errors.carrier_name_required', { row, field: 'name' });
			}
			return changes.map(({ set }) => ({ ...set, name: set.name.trim() }));
		}
	},
	update: {
		fields: ['name', 'active', 'notes'],
		transform: function* (changes, ctx) {
			for (const [row, { after }] of changes.entries()) {
				if (!after.name.trim())
					return yield* ctx.refuse('errors.carrier_name_required', { row, field: 'name' });
			}
			return changes.map(({ set }) => ({
				...set,
				...(set.name !== undefined ? { name: set.name.trim() } : {})
			}));
		}
	},
	delete: {}
});
