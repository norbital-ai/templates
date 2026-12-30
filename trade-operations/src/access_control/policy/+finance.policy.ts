import { policy } from '@norbital-ai/fuselage';
import {
	flowing,
	localContacts,
	ownProfile,
	releaseFields
} from '../../service/order_review/+service.js';
import { review, reviewRelease } from '../../service/order_review/io.js';

/** An exception to commission is a commercial manager's to agree to. */
function* managerAgrees(_: unknown, ctx: Parameters<typeof review>[0]) {
	return yield* review(ctx);
}

export default policy({
	description: 'Finance manages order-scoped billing and payment evidence.',
	capabilities: {
		apps: ['dashboard', 'sales', 'purchasing', 'logistics', 'finance', 'partners', 'reports'],
		automations: ['commission_run', 'month_commission']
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
						? yield* review(ctx)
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
		account_entries: { read: true, queries: { unpaid: {} } },
		source_purchase_orders: { read: { history: true } },
		parties: {
			read: { history: true },
			// the rest mirrors Kingdee; Finance says which partners are related parties
			update: { fields: ['related_party'] }
		},
		settlements: { read: true },
		packagings: { read: true },
		brands: { read: true },
		brand_assignments: { read: true },
		products: { read: true },
		warehouses: { read: true },
		stock_snapshots: { read: true },
		credit_controls: { read: true },
		stock_balance_history: { read: true },
		credit_snapshots: { read: true },
		credit_release_orders: { read: true },
		credit_releases: {
			read: { history: true },
			update: {
				fields: releaseFields,
				verdict: function* (changes, ctx) {
					return yield* reviewRelease(changes, ctx);
				}
			}
		},
		commercial_settings: { read: true, update: { fields: ['financing_interest_rate_pct'] } },
		pricing_floors: { read: { history: true } },
		commission_rules: { read: true },
		sys_user: { read: true },
		sys_team: { read: true },
		approval_request: { read: true },
		orders: {
			read: { history: true },
			queries: { ledger: {} },
			update: {
				fields: [
					'logistics_fee',
					'other_freight',
					'acceptance_discount_fee',
					'estimated_fx_rate',
					'kingdee_action'
				]
			}
		},
		order_groups: {
			queries: {
				default: { history: true },
				schedule: { where: { order: { is: { active: { eq: true } } } } }
			},
			update: { fields: ['arrived_on'] }
		},
		order_lines: {
			queries: {
				default: { history: true },
				schedule: { where: { order: { is: { active: { eq: true } } } } },
				planned_payables: {},
				brands: {},
				past: {},
				flow: flowing,
				traded: {},
				logistics: {}
			},
			update: {
				fields: ['estimated_payment_date'],
				where: { order: { is: { direction: { eq: 'purchasing' } } } }
			}
		},
		order_line_purchase_links: { read: { history: true } },
		order_amendments: { read: { history: true } },
		order_files: { read: { history: true } },
		activities: { read: { history: true }, create: {}, update: {} },
		contacts: { read: { history: true }, ...localContacts },
		user_profiles: { ...ownProfile, queries: { employees: {} } }
	}
});
