import { policy } from '@norbital-ai/fuselage';
import { flowing, ownProfile } from '../../lib/order-review.js';

export default policy({
	description: 'Logistics records delivery and receipt quantities without commercial prices.',
	capabilities: { apps: ['operations'], automations: ['ask_for_goods'] },
	grants: {
		sys_integration: { read: { where: { integration: { eq: 'kingdee' } } } },
		sys_user: { read: true },
		source_stock_commitments: { read: true },
		transactions: { outputs: { logistics: { history: true } } },
		credit_controls: { read: true },
		credit_releases: { outputs: { logistics: { history: true } } },
		commercial_settings: { outputs: { logistics: {} } },
		parties: { outputs: { logistics: {} } },
		warehouses: { read: true },
		packagings: { read: true },
		brands: { read: true },
		brand_assignments: { read: true },
		stock_snapshots: { outputs: { logistics: {} } },
		stock_balance_history: { read: true },
		contacts: { read: true },
		products: { outputs: { logistics: {} } },
		orders: { outputs: { logistics: { history: true } } },
		order_groups: {
			outputs: {
				logistics: { history: true },
				schedule: { where: { order: { is: { active: { eq: true } } } } }
			}
		},
		order_lines: {
			outputs: {
				logistics: { history: true },
				schedule: { where: { order: { is: { active: { eq: true } } } } },
				flow: flowing
			}
		},
		order_amendments: {
			outputs: { logistics: { where: { commercial: { eq: false } }, history: true } }
		},
		activities: { read: { history: true }, create: {}, update: {} },
		user_profiles: ownProfile
	}
});
