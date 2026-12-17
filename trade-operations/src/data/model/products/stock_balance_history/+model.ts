import { model } from '@norbital-ai/fuselage';

/**
 * Sparse run-length-encoded end-of-day stock balances per `(source, product, region_key)`.
 * Written only when observed `SUM(stock_snapshots.on_hand)` changes for a touched pool.
 */
export default model('stock_balance_history', {
	description: 'models.stock_balance_history.description',
	record_label: "record.region_key + ' · ' + string(record.on_date)",
	fields: {
		source: { kind: 'ref', to: 'sys_integration', where: { integration: { eq: 'kingdee' } } },
		product: { kind: 'ref', to: 'products' },
		region_key: { kind: 'text' },
		on_date: { kind: 'date' },
		closing_on_hand: { kind: 'decimal', scale: 3 },
		unit: { kind: 'text', optional: true }
	},
	outputs: {
		default: { fields: 'all' }
	},
	constraints: {
		one_per_pool_day: { unique: ['source', 'product', 'region_key', 'on_date'], import_key: true }
	},
	indexes: {
		by_pool_date: { on: ['source', 'product', 'region_key', 'on_date'] }
	},
	create: { fields: 'all' },
	update: { fields: 'all' }
});
