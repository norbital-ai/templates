import { policy } from '@norbital-ai/fuselage';
import { ownProfileFields } from '../../lib/order-review.js';

const OWN_PROFILE = { user_id: { eq: { var: 'actor.id' } } } as const;

export default policy({
	description: 'Logistics records delivery and receipt quantities without commercial prices.',
	capabilities: { apps: ['operations'], automations: ['ping_stock_holder'] },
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
		brand_logistics: { read: true },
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
				schedule: { where: { order: { is: { active: { eq: true } } } } }
			}
		},
		order_amendments: {
			outputs: { logistics: { where: { commercial: { eq: false } }, history: true } }
		},
		activities: { read: { history: true }, create: {}, update: {} },
		user_profiles: {
			read: { where: OWN_PROFILE, history: true },
			create: {
				fields: ['user_id', ...ownProfileFields],
				where: OWN_PROFILE,
				refuse: 'errors.profile_own_only'
			},
			update: {
				fields: [...ownProfileFields],
				where: OWN_PROFILE,
				refuse: 'errors.profile_own_only'
			}
		}
	}
});
