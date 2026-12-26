const active = { order: { is: { active: { eq: true } } } } as const;
const read = { read: { history: true } } as const;

/** Every order, partner, stock figure, invoice and payment in full, whoever owns it. Commission is pay, and is not here. */
export const everyRecord = {
	sys_integration: { read: { where: { integration: { eq: 'kingdee' } } } },
	sys_user: { read: true },
	source_lot_costs: { read: true },
	source_stock_commitments: { read: true },
	source_purchase_orders: read,
	document_templates: { read: { where: { status: { eq: 'published' } } } },
	transactions: read,
	source_payments: read,
	trade_lines: { read: true },
	account_entries: { read: true, queries: { unpaid: {} } },
	parties: read,
	contacts: read,
	settlements: { read: true },
	packagings: { read: true },
	brands: { read: true },
	brand_assignments: { read: true },
	products: { read: true },
	warehouses: { read: true },
	stock_snapshots: { read: true },
	stock_balance_history: { read: true },
	credit_controls: { read: true },
	credit_snapshots: { read: true },
	credit_release_orders: { read: true },
	credit_releases: read,
	commercial_settings: { read: true },
	selling_limits: { read: true },
	pricing_floors: read,
	orders: read,
	order_groups: { queries: { default: { history: true }, schedule: { where: active } } },
	order_lines: {
		queries: { default: { history: true }, schedule: { where: active }, traded: {} }
	},
	order_amendments: read,
	order_files: read,
	activities: read
} as const;
