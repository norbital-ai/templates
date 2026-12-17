import { model } from '@norbital-ai/fuselage';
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
		reservation_window_days: {
			kind: 'int',
			min: 1,
			default: 7
		},
		overdue_stale_days: {
			kind: 'int',
			min: 1,
			default: 30
		}
	},
	outputs: {
		default: { fields: 'all' },
		logistics: {
			fields: ['code', 'stock_fresh_minutes', 'reservation_window_days', 'overdue_stale_days']
		}
	},
	constraints: { natural_key: { unique: ['code'], import_key: true } },
	update: {
		fields: [
			'freight_treatment',
			'floor_rule',
			'stock_fresh_minutes',
			'reservation_window_days',
			'overdue_stale_days'
		]
	}
});
