import { policy } from '@norbital-ai/fuselage';
export default policy({
	description: 'The Kingdee syncs mirror ledger rows.',
	grants: {
		sys_user: { read: true },
		user_profiles: { read: true },
		sys_integration: { read: { where: { integration: { eq: 'kingdee' } } } },
		// an SO created in Kingdee is confirmed here under the rule and freight treatment in force
		commission_rules: { read: true },
		commercial_settings: { read: true },
		parties: { read: true, create: {}, update: {} },
		products: { read: true, create: {}, update: {} },
		warehouses: { read: true, create: {}, update: {} },
		settlements: { read: true, create: {}, update: {} },
		packagings: { read: true, create: {}, update: {} },
		contacts: { crud: true },
		stock_snapshots: { crud: true },
		credit_snapshots: { read: true, create: {}, update: {} },
		credit_releases: {
			read: true,
			create: {},
			update: {
				fields: [
					'external_code',
					'source',
					'delivery_fid',
					'bill_number',
					'bill_on',
					'party',
					'order',
					'delivery',
					'settlement_name',
					'currency',
					'source_status',
					'bill_amount',
					'credit_limit',
					'credit_days',
					'credit_used',
					'over_limit',
					'overdue_days',
					'oldest_overdue_bill',
					'block_reasons',
					'source_oper_date',
					'content_hash',
					'audit_seen_at',
					'temp_bump_status',
					'temp_bump_restore',
					'released_by',
					'released_at',
					'release_log_key',
					'observed_at'
				]
			}
		},
		source_lot_costs: { read: true, create: {}, update: {} },
		source_stock_commitments: { read: true, create: {}, update: {} },
		source_receivables: { read: true, create: {}, update: {} },
		source_payables: { read: true, create: {}, update: {} },
		source_purchase_orders: { read: true, create: {}, update: {} },
		source_sales_lines: { read: true, create: {}, update: {} },
		source_payments: { read: true, create: {}, update: {} },
		source_purchase_lines: { read: true, create: {}, update: {} },
		transactions: { read: true, create: {}, update: {} },
		orders: { read: true, create: {}, update: { moves: { status: ['draft->confirmed'] } } },
		order_lines: { crud: true }
	}
});
