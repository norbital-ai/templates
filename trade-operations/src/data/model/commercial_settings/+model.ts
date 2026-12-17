import { model } from '@norbital-ai/fuselage';
import { DEFAULT_CHECKS } from '../../../lib/workspace-defaults.js';

export default model('commercial_settings', {
	description: 'models.commercial_settings.description',
	record_label: "'Commercial settings'",
	fields: {
		freight_treatment: { kind: 'enum', values: ['deduct', 'include'], default: 'deduct' },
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
		// what the daily checks look for: deliveries this many days ahead, lots and unpaid invoices past these ages
		remind_days: { kind: 'int', min: 2, max: 60, default: DEFAULT_CHECKS.remind_days },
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
			'freight_treatment',
			'floor_rule',
			'stock_fresh_minutes',
			'remind_days',
			'old_stock_days',
			'overdue_days'
		]
	}
});
