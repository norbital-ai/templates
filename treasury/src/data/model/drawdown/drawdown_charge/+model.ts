import { model } from '@norbital-ai/fuselage';
import { CHARGE_TYPES } from '../../../../service/charges/+service.ts';
export default model('drawdown_charge', {
	description: 'models.drawdown_charge.description',
	icon: 'lucide:receipt',
	record_label: 'record.charge_type',
	fields: {
		drawdown: { kind: 'ref', to: 'drawdown', inverse: 'charges', on_delete: 'cascade' },
		charge_type: {
			kind: 'enum',
			values: CHARGE_TYPES,
			default: 'commission'
		},
		stage: { kind: 'enum', values: ['drawdown', 'settlement'], default: 'drawdown' },
		description: { kind: 'text', optional: true },
		currency: { kind: 'currency', default: 'USD' },
		amount: { kind: 'money', currency: 'currency', scale: 2 },
		fx_rate_to_usd: { kind: 'decimal', scale: 12, default: 1 },
		amount_usd: { kind: 'decimal', scale: 2, computed: 'round(amount * fx_rate_to_usd, 2)' }
	},
	constraints: {
		amount_not_negative: {
			check: { amount: { gte: 0 } },
			message: 'errors.amount_negative'
		},
		fx_rate_positive: {
			check: { fx_rate_to_usd: { gt: 0 } },
			message: 'errors.rate_positive'
		}
	},
	queries: {
		default: {
			fields: 'all',
			drawdown: { fields: ['bank_reference', 'product', 'currency', 'amount', 'start_date'] }
		},
		row: { fields: 'all' }
	}
});
