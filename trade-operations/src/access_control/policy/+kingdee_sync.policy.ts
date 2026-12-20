import { policy } from '@norbital-ai/fuselage';
export default policy({
	description: 'The Kingdee syncs mirror ledger rows.',
	grants: {
		sys_user: { read: true },
		sys_team: { read: true },
		user_profiles: { read: true },
		brand_logistics: { read: true },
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
		stock_balance_history: { read: true, create: {}, update: {} },
		stock_snapshots: { crud: true },
		credit_controls: { read: true, create: {}, update: {} },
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
					'approval_status',
					'route',
					'proposed_limit',
					'temp_bump_amount',
					'temp_bump_days',
					'reason',
					'ageing_note',
					'approved_content_hash',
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
				],
				verdict: function* (changes, ctx) {
					// Sync may clear a stale/superseded approval back to 'none', never grant 'approved'.
					const invalid = changes.findIndex(
						({ set }) =>
							set.approval_status === 'approved' ||
							(set.approval_status === 'none' &&
								(set.route != null ||
									set.proposed_limit != null ||
									set.temp_bump_amount != null ||
									set.temp_bump_days != null ||
									set.approved_content_hash != null))
					);
					return invalid >= 0
						? yield* ctx.refuse('errors.credit_release_approval_only', { row: invalid })
						: ctx.allow();
				}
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
		order_amendments: { read: true, create: {}, update: {} },
		orders: { read: true, create: {}, update: {} },
		order_groups: { crud: true },
		order_lines: { crud: true }
	}
});
