import { model } from '@norbital-ai/fuselage';
import { PRODUCT_CODES } from '../../../lib/products.js';

const CHARGE_FIELDS = [
	'charge_type',
	'stage',
	'description',
	'currency',
	'amount',
	'fx_rate_to_usd'
] as const;
/** What the figures in `lib/treasury.ts` read of a line. */
const LINE_FIELDS = [
	'status',
	'product',
	'currency',
	'amount',
	'amount_usd',
	'interest_rate_pct',
	'day_count_basis',
	'start_date',
	'due_date',
	'application_date',
	'settlement_date',
	'facility'
] as const;

/**
 * One financing line: an earmark planned by the team, then applied to a bank, drawn, and settled (repaid, paid in
 * cash, or converted into new financing). The bank's own numbers, dates, rate and settlement figures are kept exactly
 * as its advice gives them. Actual charges are its `charges`; until a stage has one, the fee rules estimate it.
 * A settled or cancelled line is sealed.
 */
export default model('drawdown', {
	description: 'models.drawdown.description',
	icon: 'lucide:hand-coins',
	record_label:
		"(record.bank_reference != null ? record.bank_reference : string(record.product)) + ' · ' + record.currency + ' ' + string(record.amount)",
	fields: {
		facility: {
			kind: 'ref',
			to: 'facility',
			inverse: 'drawdowns',
			optional: true,
			on_delete: 'restrict'
		},
		supplier: {
			kind: 'ref',
			to: 'business_partner',
			inverse: 'drawdowns',
			optional: true,
			on_delete: 'restrict'
		},
		product: { kind: 'enum', values: PRODUCT_CODES, default: 'if' },
		status: {
			kind: 'enum',
			values: ['earmarked', 'applied', 'active', 'settled', 'cancelled', 'unclear'],
			default: 'active',
			transitions: {
				earmarked: ['applied', 'active', 'cancelled'],
				applied: ['active', 'cancelled'],
				active: ['settled', 'cancelled'],
				settled: [],
				cancelled: [],
				unclear: ['active', 'settled', 'cancelled']
			}
		},
		is_archived: { kind: 'bool', default: false },
		bank_reference: { kind: 'text', optional: true },
		lc_number: { kind: 'text', optional: true },
		lc_expiry_date: { kind: 'date', optional: true },
		bill_number: { kind: 'text', optional: true },
		terms_days: { kind: 'int', min: 0, optional: true },
		currency: { kind: 'currency', default: 'USD' },
		amount: { kind: 'money', currency: 'currency', scale: 2 },
		fx_rate_to_usd: { kind: 'decimal', scale: 12, default: 1 },
		amount_usd: { kind: 'decimal', scale: 2, computed: 'round(amount * fx_rate_to_usd, 2)' },
		invoiced_amount: { kind: 'sum', of: 'invoices.amount' },
		application_date: { kind: 'date', optional: true },
		released_date: { kind: 'date', optional: true },
		start_date: { kind: 'date', optional: true },
		due_date: { kind: 'date', optional: true },
		interest_rate_pct: { kind: 'decimal', scale: 6, optional: true },
		rate_source: { kind: 'enum', values: ['manual', 'bank_advice'], optional: true },
		charge_rate_pct: { kind: 'decimal', scale: 6, optional: true },
		day_count_basis: {
			kind: 'enum',
			values: ['actual_360', 'actual_365'],
			default: 'actual_360'
		},
		expected_draw_date: { kind: 'date', optional: true },
		earliest_invoice_date: { kind: 'date', optional: true },
		purpose: { kind: 'text', optional: true },
		settlement_date: { kind: 'date', optional: true },
		settled_interest: { kind: 'money', currency: 'currency', scale: 2, optional: true },
		settled_by: { kind: 'enum', values: ['repaid', 'cash', 'converted'], optional: true },
		converted_from: {
			kind: 'ref',
			to: 'drawdown',
			inverse: 'converted_into',
			optional: true,
			on_delete: 'set_null'
		},
		discrepancy_note: { kind: 'text', optional: true },
		notes: { kind: 'text', optional: true }
	},
	constraints: {
		amount_not_negative: {
			check: { amount: { gte: 0 } },
			message: 'errors.amount_negative'
		},
		due_after_start: {
			check: {
				or: [
					{ start_date: { is_null: true } },
					{ due_date: { is_null: true } },
					{ due_date: { gt: { field: 'start_date' } } }
				]
			},
			message: 'errors.due_before_start'
		},
		settlement_fields: {
			check: {
				or: [
					{
						and: [
							{ status: { eq: 'settled' } },
							{ settlement_date: { is_null: false } },
							{ settled_by: { is_null: false } }
						]
					},
					{
						and: [
							{ status: { ne: 'settled' } },
							{ settlement_date: { is_null: true } },
							{ settled_by: { is_null: true } },
							{ settled_interest: { is_null: true } }
						]
					}
				]
			}
		},
		rate_metadata: {
			check: {
				or: [
					{ and: [{ interest_rate_pct: { is_null: true } }, { rate_source: { is_null: true } }] },
					{
						and: [{ interest_rate_pct: { is_null: false } }, { rate_source: { is_null: false } }]
					}
				]
			}
		},
		sealed_line: {
			locked: { status: { in: ['settled', 'cancelled'] } },
			except: ['is_archived', 'discrepancy_note', 'notes'],
			message: 'errors.line_sealed'
		}
	},
	indexes: {
		by_status_due: { on: ['status', 'due_date'] },
		by_reference: { text: ['bank_reference', 'lc_number', 'bill_number'] }
	},
	queries: {
		default: {
			fields: 'all',
			facility: {
				fields: [
					'name',
					'currency',
					'limit',
					'max_tenor_days',
					'day_count_basis',
					'interest_rounding'
				],
				bank: { fields: ['code', 'name', 'cut_off_time'] }
			},
			supplier: { fields: ['name'] },
			converted_from: { fields: ['bank_reference', 'product', 'currency', 'amount'] },
			charges: { fields: [...CHARGE_FIELDS] },
			invoices: { fields: ['invoice_number', 'invoice_date', 'amount', 'bank_bill_number'] },
			documents: { fields: ['doc_type', 'advice_reference', 'advice_date', 'read_status'] },
			financings: { fields: ['purchase_order'] }
		},
		row: { fields: 'all' },
		/** The whole book, for usage, costs and quotes. */
		figures: {
			fields: [...LINE_FIELDS, 'charge_rate_pct', 'supplier'],
			charges: { fields: ['amount', 'fx_rate_to_usd', 'charge_type', 'stage'] }
		},
		/** The lines a month-end report lists. */
		month_end: {
			fields: [...LINE_FIELDS, 'bank_reference', 'fx_rate_to_usd'],
			supplier: { fields: ['name'] },
			charges: { fields: ['amount', 'fx_rate_to_usd', 'stage'] }
		},
		attention: {
			fields: [
				...LINE_FIELDS,
				'discrepancy_note',
				'fx_rate_to_usd',
				'bank_reference',
				'expected_draw_date',
				'earliest_invoice_date',
				'lc_expiry_date'
			]
		}
	},
	create: {
		fields: {
			exclude: [
				'is_archived',
				'settlement_date',
				'settled_interest',
				'settled_by',
				'discrepancy_note'
			]
		},
		charges: { fields: [...CHARGE_FIELDS] }
	},
	update: {
		fields: { exclude: ['converted_from'] },
		charges: { fields: [...CHARGE_FIELDS] }
	}
});
