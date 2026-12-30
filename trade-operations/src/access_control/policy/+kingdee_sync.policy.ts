import { policy } from '@norbital-ai/fuselage';
export default policy({
	audience: 'system',
	description: 'The Kingdee syncs mirror ledger rows.',
	grants: {
		sys_user: { read: true },
		sys_team: { read: true },
		approval_request: { read: true },
		user_profiles: { read: true },
		brand_assignments: { read: true },
		sys_integration: { read: { where: { integration: { eq: 'kingdee' } } } },
		// an SO created in Kingdee is confirmed here under the commission rule in force
		commission_rules: { read: true },
		parties: { read: true, create: {}, update: {} },
		brands: { read: true, create: {}, update: {} },
		products: { read: true, create: {}, update: {} },
		warehouses: { read: true, create: {}, update: {} },
		settlements: { read: true, create: {}, update: {} },
		packagings: { read: true, create: {}, update: {} },
		contacts: { crud: true },
		stock_balance_history: { read: true, create: {}, update: {} },
		stock_snapshots: { crud: true },
		credit_controls: { read: true, create: {}, update: {} },
		credit_snapshots: { read: true, create: {}, update: {} },
		kingdee_directories: { read: true, create: {}, update: {} },
		credit_release_orders: { read: true, create: {} },
		credit_releases: {
			read: true,
			create: {},
			update: {
				fields: [
					'external_code',
					'source',
					'party',
					'currency',
					'source_status',
					'approval_status',
					'deliveries',
					'delivery_amounts',
					'delivery_count',
					'bill_numbers',
					'total_amount',
					'block_reasons',
					'route',
					'raise_from',
					'raise_to',
					'approved_fids',
					'approved_hashes',
					'reason',
					'released_by',
					'released_at',
					'observed_at'
				],
				verdict: function* (changes, ctx) {
					// Sync may take an approval back, never grant one or let a raise go further than was agreed.
					const invalid = changes.findIndex(
						({ set }) =>
							set.approval_status === 'approved' ||
							set.raise_to != null ||
							(set.approval_status === 'none' &&
								(set.route != null ||
									set.raise_from != null ||
									set.approved_fids != null ||
									set.approved_hashes != null))
					);
					return invalid >= 0
						? yield* ctx.refuse('errors.credit_release_approval_only', { row: invalid })
						: ctx.allow();
				}
			}
		},
		source_lot_costs: { read: true, create: {}, update: {} },
		source_stock_commitments: { read: true, create: {}, update: {} },
		account_entries: { crud: true },
		source_purchase_orders: { read: true, create: {}, update: {} },
		trade_lines: { crud: true },
		source_payments: { read: true, create: {}, update: {} },
		transactions: { read: true, create: {}, update: {} },
		order_amendments: { read: true, create: {}, update: {} },
		orders: { read: true, create: {}, update: {} },
		order_groups: { crud: true },
		order_lines: { crud: true },
		order_line_purchase_links: { crud: true }
	}
});
