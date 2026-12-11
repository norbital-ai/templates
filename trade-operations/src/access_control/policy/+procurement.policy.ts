import { policy } from '@norbital-ai/fuselage';
import {
	lineDeletes,
	ordersIn,
	ownProfileFields,
	purchasing,
	scopedOrders
} from '../../lib/order-review.js';

const own = { order: { is: { direction: { eq: 'purchasing' } } } } as const;
const OWN_PROFILE = { user_id: { eq: { var: 'actor.id' } } } as const;
const LOCAL_CONTACT = { primary: { eq: false } } as const;

export default policy({
	description: 'procurement commercial work scoped by order.',
	capabilities: { apps: ['operations'] },
	grants: {
		sys_integration: { read: { where: { integration: { eq: 'kingdee' } } } },
		// order owners and logistics handlers
		sys_user: { read: true },
		source_stock_commitments: { read: true },
		source_purchase_lines: { read: true },
		source_purchase_orders: { read: { history: true } },
		document_templates: { read: { where: { status: { eq: 'published' } } } },
		transactions: { read: { where: own, history: true } },
		parties: { read: true },
		settlements: { read: true },
		packagings: { read: true },
		products: { read: true },
		warehouses: { read: true },
		stock_snapshots: { read: true },
		credit_snapshots: { read: true },
		commercial_settings: { read: true },
		pricing_floors: { read: { history: true } },
		commission_rules: { read: true },
		contacts: {
			read: true,
			create: { fields: ['party', 'name', 'email', 'phone', 'job_title'] },
			// the Kingdee contact changes in Kingdee; only its sync writes it
			update: {
				fields: ['name', 'email', 'phone', 'job_title'],
				where: LOCAL_CONTACT,
				refuse: 'errors.kingdee_contact'
			},
			delete: { where: LOCAL_CONTACT, refuse: 'errors.kingdee_contact' }
		},
		orders: {
			// the layers under a purchasing order (its party, lines and documents) are read with it
			read: { where: { direction: { eq: 'purchasing' } }, history: true },
			create: { where: { direction: { eq: 'purchasing' } }, refuse: 'errors.purchasing_scope' },
			// procurement syncs its own purchase orders to Kingdee
			update: {
				verdict: function* (changes, ctx) {
					return yield* scopedOrders(changes, ctx, purchasing, 'errors.purchasing_scope');
				},
				moves: 'all'
			}
		},
		order_lines: {
			read: { where: own, history: true },
			create: { where: own, refuse: 'errors.purchasing_scope' },
			update: { where: own, refuse: 'errors.purchasing_scope' },
			delete: {
				verdict: function* (changes, ctx) {
					yield* lineDeletes(
						changes.map(({ before }) => before),
						ctx
					);
					return (yield* ordersIn(
						ctx,
						changes.map(({ before }) => before.order),
						purchasing
					))
						? ctx.allow()
						: yield* ctx.refuse('errors.purchasing_scope');
				}
			}
		},
		order_files: {
			read: { where: own, history: true },
			create: { where: own, refuse: 'errors.purchasing_scope' }
		},
		activities: {
			read: { where: own, history: true },
			create: { where: own, refuse: 'errors.purchasing_scope' },
			update: { where: own, refuse: 'errors.purchasing_scope' }
		},
		source_payments: { read: { where: own, history: true } },
		source_sales_lines: { outputs: { commercial: { where: own, history: true } } },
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
