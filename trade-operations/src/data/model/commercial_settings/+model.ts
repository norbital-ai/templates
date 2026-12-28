import { model } from '@norbital-ai/fuselage';
import { DEFAULT_CHECKS, DEFAULT_VALIDITY_MONTHS } from '../../../lib/workspace-defaults.js';
import {
	DEFAULT_HIDDEN_WHEN,
	DEFAULT_NEW_WHEN,
	productRuleFault
} from '../../../lib/product-rules.js';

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
		// daily warning threshold for open sales orders and purchase orders still unfulfilled, with downstream impact
		unfulfilled_so_days: {
			kind: 'int',
			min: 0,
			max: 60,
			default: DEFAULT_CHECKS.unfulfilled_so_days
		},
		unfulfilled_po_days: {
			kind: 'int',
			min: 0,
			max: 60,
			default: DEFAULT_CHECKS.unfulfilled_po_days
		},
		// at 08:00, release reservations on sales lines due within this many days that still have no DO (`null` disables)
		reservation_release_days: {
			kind: 'int',
			min: 0,
			max: 30,
			optional: true,
			default: DEFAULT_CHECKS.reservation_release_days
		},
		// a deposit is looked for this many days after its order's date, where the payment terms name no number of their own
		prepayment_days: { kind: 'int', min: 0, max: 60, default: DEFAULT_CHECKS.prepayment_days },
		old_stock_days: { kind: 'int', many: true, default: [...DEFAULT_CHECKS.old_stock_days] },
		overdue_days: { kind: 'int', many: true, default: [...DEFAULT_CHECKS.overdue_days] },
		// which products the order form folds away and which it marks as new: yes-or-no rules over what
		// `product-rules.ts` knows of a product
		product_hidden_when: { kind: 'text', default: DEFAULT_HIDDEN_WHEN },
		product_new_when: { kind: 'text', default: DEFAULT_NEW_WHEN }
	},
	queries: {
		default: { fields: 'all' },
		logistics: {
			fields: ['code', 'stock_fresh_minutes', 'product_hidden_when', 'product_new_when']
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
			'unfulfilled_so_days',
			'unfulfilled_po_days',
			'reservation_release_days',
			'prepayment_days',
			'old_stock_days',
			'overdue_days',
			'product_hidden_when',
			'product_new_when'
		],
		transform: function* (changes, ctx) {
			for (const [row, { set }] of changes.entries())
				for (const field of ['product_hidden_when', 'product_new_when'] as const) {
					const rule = set[field];
					if (rule !== undefined && productRuleFault(rule) !== undefined)
						yield* ctx.refuse('errors.product_rule_invalid', { row, field });
				}
			return changes.map(({ set }) => set);
		}
	}
});
