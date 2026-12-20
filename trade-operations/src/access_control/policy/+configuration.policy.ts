import { policy } from '@norbital-ai/fuselage';
export default policy({
	description: 'Commercial rule configuration; no order access.',
	capabilities: { apps: ['trade_configuration'] },
	grants: {
		sys_integration: { read: { where: { integration: { eq: 'kingdee' } } } },
		sys_user: { read: true },
		user_profiles: { crud: true, read: { history: true } },
		source_lot_costs: { read: true },
		source_stock_commitments: { read: true },
		document_templates: {
			read: { history: true },
			create: {},
			update: { moves: { status: ['draft->published'] } }
		},
		parties: {
			read: { history: true },
			update: { fields: ['tax_id', 'bank_name', 'bank_account', 'profile_notes'] }
		},
		brand_logistics: { crud: true, read: { history: true } },
		products: { read: true, update: { fields: ['logistics_handler'] } },
		warehouses: { read: true },
		stock_snapshots: { read: true },
		credit_controls: { read: true },
		stock_balance_history: { read: true },
		credit_snapshots: { read: true },
		credit_releases: { read: { history: true } },
		commercial_settings: {
			read: { history: true },
			update: {
				fields: ['floor_rule']
			}
		},
		pricing_floors: { read: { history: true }, create: {}, update: {} },
		commission_rules: { read: { history: true }, create: {}, update: {} }
	}
});
