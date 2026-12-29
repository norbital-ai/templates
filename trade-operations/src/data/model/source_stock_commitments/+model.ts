import { model } from '@norbital-ai/fuselage';

export default model('source_stock_commitments', {
	description: 'models.source_stock_commitments.description',
	record_label: 'record.source.name',
	fields: {
		source: { kind: 'ref', to: 'sys_integration', where: { integration: { eq: 'kingdee' } } },
		observed_at: { kind: 'instant' },
		entries: {
			kind: 'json',
			shape: {
				kind: 'object',
				many: true,
				fields: {
					// out: an open sales order line still to ship; in: an open purchase order line still to receive
					direction: { kind: 'enum', values: ['out', 'in'] },
					product_code: { kind: 'text' },
					warehouse: { kind: 'text', optional: true },
					unit: { kind: 'text', optional: true },
					quantity: { kind: 'text' },
					orders: {
						kind: 'object',
						many: true,
						optional: true,
						fields: {
							reference: { kind: 'text' },
							order_id: { kind: 'text', optional: true },
							delivery_on: { kind: 'date', optional: true },
							quantity: { kind: 'text' }
						}
					}
				}
			}
		},
		// Policy-safe aggregate of unmirrored Kingdee commitments: counts and quantities only, never order numbers or ids.
		summary_entries: {
			kind: 'json',
			optional: true,
			shape: {
				kind: 'object',
				many: true,
				fields: {
					direction: { kind: 'enum', values: ['out', 'in'] },
					product_code: { kind: 'text' },
					warehouse: { kind: 'text', optional: true },
					unit: { kind: 'text', optional: true },
					delivery_on: { kind: 'date', optional: true },
					quantity: { kind: 'text' },
					order_count: { kind: 'int' }
				}
			}
		}
	},
	queries: {
		default: { fields: 'all', source: { fields: ['name'] } },
		summary: { fields: ['source', 'observed_at', 'summary_entries'], source: { fields: ['name'] } }
	},
	constraints: { one_per_source: { unique: ['source'], import_key: true } },
	create: { fields: 'all' },
	update: { fields: 'all' }
});
