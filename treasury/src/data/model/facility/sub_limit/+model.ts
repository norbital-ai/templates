import { model } from '@norbital-ai/fuselage';
import { PRODUCT_CODES } from '../../../../service/products/+service.ts';
export default model('sub_limit', {
	description: 'models.sub_limit.description',
	icon: 'lucide:split',
	record_label: 'record.name',
	fields: {
		facility: { kind: 'ref', to: 'facility', inverse: 'sub_limits', on_delete: 'cascade' },
		name: { kind: 'text' },
		product: { kind: 'enum', values: PRODUCT_CODES, optional: true },
		supplier: {
			kind: 'ref',
			to: 'business_partner',
			inverse: 'sub_limits',
			optional: true,
			on_delete: 'set_null'
		},
		limit: { kind: 'money', currency: 'USD', scale: 2 }
	},
	constraints: {
		scoped_cap: {
			check: {
				or: [{ product: { is_null: false } }, { supplier: { is_null: false } }]
			}
		},
		limit_not_negative: {
			check: { limit: { gte: 0 } },
			message: 'errors.amount_negative'
		}
	},
	queries: {
		default: { fields: 'all', facility: { fields: ['name'] } },
		row: { fields: 'all' }
	},
	create: { fields: 'all' },
	update: { fields: 'all' }
});
