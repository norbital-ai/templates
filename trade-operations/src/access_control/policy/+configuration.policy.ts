import { policy } from '@norbital-ai/fuselage';
export default policy({
	audience: 'member',
	description: 'Commercial rule configuration; no order access.',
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
		parties: { read: { history: true } },
		brands: { read: true },
		brand_assignments: { read: true },
		products: { read: true },
		settlements: { read: { history: true }, update: { fields: ['archived'] } },
		warehouses: { read: true, update: { fields: ['address_override'] } },
		logistics_carriers: { crud: true, read: { history: true } },
		stock_snapshots: { read: true },
		credit_controls: { read: true },
		stock_balance_history: { read: true },
		credit_snapshots: { read: true },
		credit_release_orders: { read: true },
		credit_releases: { read: { history: true } },
		commercial_settings: {
			read: { history: true },
			update: {
				fields: ['floor_rule', 'product_hidden_when', 'product_new_when']
			}
		},
		selling_limits: { crud: true, read: { history: true } },
		pricing_floors: { read: { history: true }, create: {}, update: {} },
		commission_rules: { read: { history: true }, create: {}, update: {} }
	}
});
