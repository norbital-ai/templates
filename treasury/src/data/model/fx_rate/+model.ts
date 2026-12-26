import { model } from '@norbital-ai/fuselage';
export default model('fx_rate', {
	description: 'models.fx_rate.description',
	icon: 'lucide:arrow-left-right',
	record_label: 'record.currency',
	fields: {
		currency: { kind: 'currency' },
		rate_date: { kind: 'date' },
		usd_per_unit: { kind: 'decimal', scale: 12 },
		preliminary: { kind: 'bool', default: false }
	},
	constraints: {
		fx_per_day: { unique: ['currency', 'rate_date'], import_key: true },
		usd_per_unit_positive: {
			check: { usd_per_unit: { gt: 0 } },
			message: 'errors.rate_positive'
		}
	},
	queries: {
		default: 'all',
		/** Years of days at a time: only what values an amount. */
		rates: { fields: ['currency', 'rate_date', 'usd_per_unit'] }
	},
	create: { fields: 'all' },
	update: { fields: 'all' }
});
