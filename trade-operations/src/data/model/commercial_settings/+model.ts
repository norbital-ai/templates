import { model } from '@norbital-ai/fuselage';
import { DEFAULT_CHECKS, DEFAULT_VALIDITY_MONTHS } from '../../../lib/workspace-defaults.js';

export default model('commercial_settings', {
	description: 'models.commercial_settings.description',
	record_label: "'Commercial settings'",
	fields: {
		code: {
			kind: 'enum',
			values: ['default'],
			default: 'default',
			hidden: true
		},
		// a sales line below its floor, or with none: a hint, a commercial manager's approval, or refused
		floor_rule: { kind: 'enum', values: ['warn', 'approve', 'refuse'], default: 'warn' },
		stock_fresh_minutes: {
			kind: 'int',
			min: 1,
			default: 30
		},
		// a quotation or contract stands this many calendar months from the order's date
		validity_months: { kind: 'int', min: 1, max: 24, default: DEFAULT_VALIDITY_MONTHS },
		// what the morning looks for: deliveries this many days ahead without goods, and without a delivery order; lots and
		// unpaid invoices past these ages
		remind_days: { kind: 'int', min: 2, max: 60, default: DEFAULT_CHECKS.remind_days },
		delivery_order_days: {
			kind: 'int',
			min: 0,
			max: 60,
			default: DEFAULT_CHECKS.delivery_order_days
		},
		old_stock_days: { kind: 'int', many: true, default: [...DEFAULT_CHECKS.old_stock_days] },
		overdue_days: { kind: 'int', many: true, default: [...DEFAULT_CHECKS.overdue_days] }
	},
	outputs: {
		default: { fields: 'all' },
		logistics: {
			fields: ['code', 'stock_fresh_minutes']
		}
	},
	constraints: { natural_key: { unique: ['code'], import_key: true } },
	update: {
		fields: [
			'floor_rule',
			'stock_fresh_minutes',
			'validity_months',
			'remind_days',
			'delivery_order_days',
			'old_stock_days',
			'overdue_days'
		]
	}
});
