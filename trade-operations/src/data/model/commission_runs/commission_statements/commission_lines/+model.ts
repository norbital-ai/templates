import { model } from '@norbital-ai/fuselage';

/** One reason a statement comes to what it does: a receipt on an invoice line, or what a closed month still owes on one. */
export default model('commission_lines', {
	description: 'models.commission_lines.description',
	record_label: 'record.reference',
	fields: {
		statement: { kind: 'ref', to: 'commission_statements', inverse: 'lines', owned: true },
		status: { kind: 'enum', values: ['earned', 'ineligible', 'unresolved', 'adjustment'] },
		// the month it is for: the run's own, or an earlier one on an adjustment
		period: { kind: 'date', precision: 'month' },
		// what is paid for: `line:<Kingdee invoice line>` or `override:<id>`. A month's lines add up by it.
		subject: { kind: 'text', hidden: true },
		reason: {
			kind: 'enum',
			optional: true,
			values: [
				'paid_late',
				'no_rule_gap',
				'not_eligible',
				'owner_unverified',
				'rule_missing',
				'floor_missing',
				'unit_mismatch',
				'expression_error',
				'due_missing',
				'receipt_unmatched'
			]
		},
		order: { kind: 'ref', to: 'orders', optional: true, on_delete: 'set_null' },
		// the invoice, or why an exception was made
		reference: { kind: 'text' },
		invoiced_on: { kind: 'date', optional: true },
		product: { kind: 'text', optional: true },
		quantity: { kind: 'decimal', scale: 3, optional: true },
		unit: { kind: 'text', optional: true },
		currency: { kind: 'currency' },
		floor_net: { kind: 'decimal', scale: 8, optional: true },
		// over the minimum price, for each basis unit
		spread: { kind: 'decimal', scale: 8, optional: true },
		basis_unit: { kind: 'text', optional: true },
		receipt: { kind: 'text', optional: true },
		// the last day money for it earned, by the rule of its order's day
		due_on: { kind: 'date', optional: true },
		received_on: { kind: 'date', optional: true },
		days_to_pay: { kind: 'int', optional: true },
		received: { kind: 'money', currency: 'currency', optional: true },
		// on an adjustment: what closed runs paid for this already
		paid_before: { kind: 'money', currency: 'currency', optional: true },
		// none on a line that cannot be worked out yet
		amount: { kind: 'money', currency: 'currency', optional: true }
	},
	queries: {
		default: {
			fields: 'all',
			order: { fields: ['number'], party: { fields: ['name'] } },
			statement: { fields: ['owner', 'run'] }
		},
		// the lines a run holds, as it goes through them again
		held: { fields: 'all', statement: { fields: ['run'] } },
		row: { fields: 'all' }
	},
	constraints: {
		unresolved_has_no_amount: {
			check: {
				or: [
					{ status: { eq: 'unresolved' }, amount: { is_null: true } },
					{ status: { ne: 'unresolved' }, amount: { is_null: false } }
				]
			}
		}
	},
	indexes: { by_period: { on: ['period', 'subject'] } }
});
