import { model } from '@norbital-ai/fuselage';
/**
 * How many USD one unit of a currency buys on a date: the official daily rate (`mas_rates`, once a connection is
 * set) or one Treasury keys in. The feed replaces a keyed rate only on a day it publishes. Financing lines,
 * month-ends and FX hedges all read it.
 */
export default model('fx_rate', {
	description: 'How many USD one unit of a currency buys, on a date.',
	icon: 'lucide:arrow-left-right',
	record_label: 'record.currency',
	fields: {
		currency: { kind: 'currency' },
		rate_date: { kind: 'date' },
		usd_per_unit: { kind: 'decimal', scale: 12 },
		/** Published as preliminary; the next fetch replaces it with the final rate. */
		preliminary: { kind: 'bool', default: false }
	},
	constraints: {
		fx_per_day: { unique: ['currency', 'rate_date'], import_key: true }
	},
	outputs: { default: 'all' },
	create: { fields: 'all' },
	update: { fields: 'all' }
});
