import { model } from '@norbital-ai/fuselage';
/**
 * A credit line at a bank, owned by a group company: the limit, the pricing reference, the day basis
 * and rounding the bank uses on its advices, and the longest tenor it will finance. The fee rules it
 * charges by hang off it.
 */
export default model('facility', {
	description: 'models.facility.description',
	icon: 'lucide:gauge',
	record_label: 'record.name',
	fields: {
		bank: { kind: 'ref', to: 'bank', inverse: 'facilities' },
		name: { kind: 'text' },
		currency: { kind: 'currency', default: 'USD' },
		limit: { kind: 'money', currency: 'currency', scale: 2, default: 0 },
		status: { kind: 'enum', values: ['active', 'expired'], default: 'active' },
		margin_pct: { kind: 'decimal', scale: 6, optional: true },
		pricing_basis: { kind: 'text', optional: true },
		day_count_basis: { kind: 'enum', values: ['actual_360', 'actual_365'], default: 'actual_360' },
		interest_rounding: {
			kind: 'enum',
			values: ['nearest_cent', 'down_to_cent'],
			default: 'nearest_cent'
		},
		max_tenor_days: { kind: 'int', min: 0, optional: true },
		tenor_start_rule: {
			kind: 'enum',
			values: ['invoice_date', 'disbursement_date', 'bill_of_lading_date'],
			optional: true
		},
		early_settlement_penalty: { kind: 'text', optional: true },
		review_date: { kind: 'date', optional: true },
		expiry_date: { kind: 'date', optional: true },
		security: { kind: 'text', optional: true }
	},
	constraints: {
		facility_name_per_bank: { unique: ['bank', 'name'] }
	},
	queries: {
		default: {
			fields: 'all',
			bank: { fields: ['code', 'name', 'cut_off_time', 'offered_products'] },
			sub_limits: { fields: ['name', 'product', 'supplier', 'limit'] },
			fees: {
				fields: [
					'fee_type',
					'product',
					'stage',
					'method',
					'currency',
					'rate_pct',
					'amount',
					'minimum_amount',
					'minimum_currency',
					'include_in_estimates'
				]
			},
			drawdowns: { fields: ['bank_reference', 'status', 'currency', 'amount', 'due_date'] },
			letters_of_offer: { fields: ['title', 'next_review_date'] },
			watch_points: { fields: ['category', 'text'] }
		},
		row: { fields: 'all' },
		/** What the figures in `lib/treasury.ts` read of a facility, with its bank's code and what the bank does. */
		terms: {
			fields: [
				'name',
				'status',
				'limit',
				'max_tenor_days',
				'day_count_basis',
				'interest_rounding',
				'margin_pct',
				'review_date'
			],
			bank: { fields: ['code', 'offered_products'] }
		}
	},
	create: {
		fields: 'all',
		sub_limits: { fields: ['name', 'product', 'supplier', 'limit'] },
		fees: {
			fields: [
				'fee_type',
				'product',
				'stage',
				'method',
				'currency',
				'rate_pct',
				'amount',
				'minimum_amount',
				'minimum_currency',
				'include_in_estimates',
				'notes'
			]
		}
	},
	update: {
		fields: 'all',
		sub_limits: { fields: ['name', 'product', 'supplier', 'limit'] },
		fees: {
			fields: [
				'fee_type',
				'product',
				'stage',
				'method',
				'currency',
				'rate_pct',
				'amount',
				'minimum_amount',
				'minimum_currency',
				'include_in_estimates',
				'notes'
			]
		}
	}
});
