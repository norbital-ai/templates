import { model } from '@norbital-ai/fuselage';

/**
 * A product's closing stock per warehouse region: on the day each month opens, where it holds goods then, and after it
 * on the days it changed. So within a month the earlier row stands between two, a month with no row held nothing, and a
 * day is read from its own month whatever came before (`closingOn`). It is what Kingdee's books say of the day, so a
 * document dated back changes it, for as long as Kingdee has the day's month open. From today on there are rows only
 * where an audited document is dated ahead (`datedAhead`).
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
	queries: {
		default: { fields: 'all' },
		// what a day's balance is read from: many days at once, so no more than that
		days: {
			fields: ['source', 'product', 'region_key', 'on_date', 'closing_on_hand', 'unit']
		}
	},
	constraints: {
		one_per_pool_day: { unique: ['source', 'product', 'region_key', 'on_date'], import_key: true }
	},
	// every read is of some months, whatever the product: it costs those months, not the years kept
	indexes: { by_day: { on: ['on_date'] } },
	create: { fields: 'all' },
	update: { fields: 'all' }
});
