import { policy } from '@norbital-ai/fuselage';
import {
	ownProfileFields,
	purchasing,
	pureLinkUpdate,
	review,
	scopedOrders
} from '../../lib/order-review.js';

const own = { order: { is: { direction: { eq: 'purchasing' } } } } as const;
const OWN_PROFILE = { user_id: { eq: { var: 'actor.id' } } } as const;
const LOCAL_CONTACT = { primary: { eq: false } } as const;
/** A change to the lines or batches of a purchase order, which a commercial manager agrees to first. */
const reviewed = {
	where: own,
	refuse: 'errors.purchasing_scope',
	verdict: function* (_changes: unknown, ctx: Parameters<typeof review>[0]) {
		return yield* review(ctx, 'manager');
	}
} as const;

export default policy({
	description: 'procurement commercial work scoped by order.',
	capabilities: { apps: ['operations'], automations: ['ask_for_goods'] },
	grants: {
		sys_integration: { read: { where: { integration: { eq: 'kingdee' } } } },
		// order owners and logistics handlers
		sys_user: { read: true },
		source_stock_commitments: { read: true },
		source_purchase_orders: { read: { history: true } },
		document_templates: { read: { where: { status: { eq: 'published' } } } },
		transactions: { read: { where: own, history: true } },
		order_amendments: { read: { where: own, history: true } },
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
			create: {
				verdict: function* (changes, ctx) {
					const away = changes.findIndex(({ after: row }) => row.direction !== 'purchasing');
					if (away >= 0)
						return yield* ctx.refuse('errors.purchasing_scope', { row: away, field: 'direction' });
					return yield* review(ctx, 'manager');
				}
			},
			// procurement links its own purchase orders directly; any other edit to an existing PO (unlinked or linked) requires manager approval
			update: {
				verdict: function* (changes, ctx) {
					yield* scopedOrders(changes, ctx, purchasing, 'errors.purchasing_scope');
					if (pureLinkUpdate(changes)) return ctx.allow();
					return yield* review(ctx, 'manager');
				}
			}
		},
		order_groups: {
			outputs: {
				default: { where: own, history: true },
				schedule: { where: { order: { is: { active: { eq: true } } } } }
			},
			create: reviewed,
			update: reviewed,
			delete: reviewed
		},
		order_lines: {
			outputs: {
				default: { where: own, history: true },
				schedule: { where: { order: { is: { active: { eq: true } } } } }
			},
			create: reviewed,
			update: reviewed,
			delete: reviewed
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
		trade_lines: { read: { where: { direction: { eq: 'purchasing' } } } },
		// the invoices of purchase orders: what else a supplier is owed is Finance's
		account_entries: {
			read: { where: { direction: { eq: 'purchasing' }, order: { is_null: false } } }
		},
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
