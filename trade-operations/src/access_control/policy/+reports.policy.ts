import { policy } from '@norbital-ai/fuselage';

const active = { order: { is: { active: { eq: true } } } } as const;

// Automations run as the system, where nobody's team exists, so they cannot borrow `manager`: a manager's sales
// orders are scoped to their team. This grants the same reads with no one to scope them to.
export default policy({
	description:
		'What the aging reports and the daily checks read: every order and ledger, whoever owns it.',
	grants: {
		sys_integration: { read: { where: { integration: { eq: 'kingdee' } } } },
		sys_user: { read: true },
		source_lot_costs: { read: true },
		source_stock_commitments: { read: true },
		document_templates: { read: { where: { status: { eq: 'published' } } } },
		transactions: { read: true },
		order_amendments: { read: true },
		commission_runs: { read: true },
		commission_closings: { read: true },
		commission_statements: { read: true },
		commission_lines: { read: true },
		commission_overrides: { read: true },
		parties: { read: true },
		settlements: { read: true },
		packagings: { read: true },
		brand_logistics: { read: true },
		products: { read: true },
		warehouses: { read: true },
		stock_snapshots: { read: true },
		credit_controls: { read: true },
		stock_balance_history: { read: true },
		credit_snapshots: { read: true },
		credit_releases: { read: true },
		commercial_settings: { read: true },
		pricing_floors: { read: true },
		commission_rules: { read: true },
		orders: { read: true },
		order_groups: { outputs: { default: {}, schedule: { where: active } } },
		order_lines: { outputs: { default: {}, schedule: { where: active } } },
		order_files: { read: true },
		activities: { read: true },
		contacts: { read: true },
		source_payments: { read: true },
		account_entries: { read: true },
		source_purchase_orders: { read: true },
		trade_lines: { read: true },
		user_profiles: { read: true }
	}
});
