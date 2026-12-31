import { policy } from '@norbital-ai/fuselage';
import { flowing, ownProfile } from '../../service/order_review/+service.js';

export default policy({
	audience: 'member',
	description: 'Logistics records delivery and receipt quantities without commercial prices.',
	grants: {
		sys_integration: { read: { where: { integration: { eq: 'kingdee' } } } },
		sys_user: { read: true },
		source_stock_commitments: { read: true },
		transactions: {
			queries: { logistics: { where: { kind: { eq: 'delivery' } }, history: true } }
		},
		credit_controls: { read: true },
		credit_release_orders: { read: true },
		credit_releases: { queries: { logistics: { history: true } } },
		commercial_settings: { queries: { logistics: {} } },
		parties: { queries: { logistics: {} } },
		warehouses: { read: true, update: { fields: ['address_override'] } },
		logistics_carriers: { read: true, create: {}, update: {} },
		settlements: { read: true },
		packagings: { read: true },
		brands: { read: true },
		brand_assignments: { read: true },
		stock_snapshots: { queries: { logistics: {}, row: {} } },
		stock_balance_history: { read: true },
		contacts: { read: true },
		products: { queries: { logistics: {}, stock: {} } },
		orders: {
			queries: { logistics: { history: true } },
			update: { fields: ['logistics_carrier', 'logistics_fee', 'other_freight'] }
		},
		order_groups: {
			queries: {
				logistics: { history: true },
				schedule: { where: { order: { is: { active: { eq: true } } } } }
			},
			update: { fields: ['arrived_on'] }
		},
		order_lines: {
			queries: {
				unpriced: {},
				logistics: { history: true },
				schedule: { where: { order: { is: { active: { eq: true } } } } },
				brands: {},
				past: {},
				flow: flowing
			}
		},
		order_amendments: {
			queries: { logistics: { where: { commercial: { eq: false } }, history: true } }
		},
		activities: { read: { history: true }, create: {}, update: {} },
		user_profiles: ownProfile
	}
});
