import { policy } from '@norbital-ai/fuselage';
import {
	flowing,
	localContacts,
	ownProfile,
	releaseFields,
	review,
	reviewRelease
} from '../../lib/order-review.js';

/** An exception to commission is a commercial manager's to agree to. */
function* managerAgrees(_: unknown, ctx: Parameters<typeof review>[0]) {
	return yield* review(ctx, 'manager');
}

export default policy({
	description: 'Finance manages order-scoped billing and payment evidence.',
	capabilities: {
		apps: ['operations'],
		automations: ['kingdee_order_status', 'ask_for_goods', 'commission_run']
	},
	grants: {
		sys_integration: { read: { where: { integration: { eq: 'kingdee' } } } },
		source_lot_costs: { read: true },
		source_stock_commitments: { read: true },
		document_templates: { read: { where: { status: { eq: 'published' } } } },
		transactions: { read: { history: true } },
		// Finance has a run worked out, sees it whole, and asks a commercial manager to close it
		commission_runs: {
			read: { history: true },
			update: {
				fields: ['status', 'note'],
				moves: { status: ['draft->closed'] },
				verdict: function* (changes, ctx) {
					return changes.some(({ after }) => after.status === 'closed')
						? yield* review(ctx, 'manager')
						: ctx.allow();
				}
			},
			delete: {}
		},
		commission_closings: { read: true },
		commission_statements: { read: true },
		commission_lines: { read: true },
		commission_overrides: {
			read: { history: true },
			create: { verdict: managerAgrees },
			update: { verdict: managerAgrees },
			delete: { verdict: managerAgrees }
		},
		source_payments: { read: { history: true } },
		trade_lines: { read: true },
		account_entries: { read: true },
		source_purchase_orders: { read: { history: true } },
		parties: {
			read: { history: true },
			// the rest mirrors Kingdee; Finance maintains related-party classification & partner profile locally
			update: {
				fields: ['related_party', 'tax_id', 'bank_name', 'bank_account', 'profile_notes']
			}
		},
		settlements: { read: true },
		packagings: { read: true },
		brand_logistics: { read: true },
		products: { read: true },
		warehouses: { read: true },
		stock_snapshots: { read: true },
		credit_controls: { read: true },
		stock_balance_history: { read: true },
		credit_snapshots: { read: true },
		credit_releases: {
			read: { history: true },
			update: {
				fields: releaseFields,
				verdict: function* (changes, ctx) {
					return yield* reviewRelease(changes, ctx, 'crc', 'manager');
				}
			}
		},
		commercial_settings: { read: true },
		pricing_floors: { read: { history: true } },
		commission_rules: { read: true },
		sys_user: { read: true },
		orders: { read: { history: true } },
		order_groups: {
			outputs: {
				default: { history: true },
				schedule: { where: { order: { is: { active: { eq: true } } } } }
			}
		},
		order_lines: {
			outputs: {
				default: { history: true },
				schedule: { where: { order: { is: { active: { eq: true } } } } },
				flow: flowing
			}
		},
		order_amendments: { read: { history: true } },
		order_files: { read: { history: true } },
		activities: { read: { history: true }, create: {}, update: {} },
		contacts: { read: { history: true }, ...localContacts },
		user_profiles: { ...ownProfile, outputs: { employees: {} } }
	}
});
