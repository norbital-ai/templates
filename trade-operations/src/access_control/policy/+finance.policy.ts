import { policy } from '@norbital-ai/fuselage';
import { ownProfileFields, review } from '../../lib/order-review.js';

const OWN_PROFILE = { user_id: { eq: { var: 'actor.id' } } } as const;
const LOCAL_CONTACT = { primary: { eq: false } } as const;

export default policy({
	description: 'Finance manages order-scoped billing and payment evidence.',
	capabilities: {
		apps: ['operations'],
		automations: [
			'kingdee_order_status',
			'overdue_receivables',
			'receivables_aging',
			'payables_aging'
		]
	},
	grants: {
		sys_integration: { read: { where: { integration: { eq: 'kingdee' } } } },
		source_lot_costs: { read: true },
		source_stock_commitments: { read: true },
		source_purchase_lines: { read: true },
		document_templates: { read: { where: { status: { eq: 'published' } } } },
		transactions: { read: { history: true } },
		commission_payouts: { read: { history: true }, create: {} },
		commission_statements: { read: { history: true }, create: {} },
		source_payments: { read: { history: true } },
		source_sales_lines: { read: { history: true } },
		source_receivables: { read: { history: true } },
		source_payables: { read: { history: true } },
		source_purchase_orders: { read: { history: true } },
		parties: {
			read: { history: true },
			// the rest mirrors Kingdee; Finance maintains related-party classification & partner profile locally; credit limit target changes require manager review
			update: {
				fields: [
					'related_party',
					'tax_id',
					'bank_name',
					'bank_account',
					'profile_notes',
					'credit_limit_target',
					'credit_days_target'
				],
				verdict: function* (changes, ctx) {
					const creditChanged = changes.some(
						({ before, after }) =>
							before.credit_limit_target !== after.credit_limit_target ||
							before.credit_days_target !== after.credit_days_target
					);
					return creditChanged ? yield* review(ctx, 'manager') : ctx.allow();
				}
			}
		},
		settlements: { read: true },
		packagings: { read: true },
		products: { read: true },
		warehouses: { read: true },
		stock_snapshots: { read: true },
		credit_snapshots: { read: true },
		credit_releases: {
			read: { history: true },
			update: {
				fields: ['approval_status', 'route', 'proposed_limit', 'reason'],
				verdict: function* (changes, ctx) {
					const invalid = changes.findIndex(
						({ before, after }) =>
							before.source_status !== 'blocked' ||
							before.approval_status !== 'none' ||
							after.approval_status !== 'approved'
					);
					return invalid >= 0
						? yield* ctx.refuse('errors.credit_release_approval_only', { row: invalid })
						: yield* review(ctx, 'manager');
				}
			}
		},
		commercial_settings: { read: true },
		pricing_floors: { read: { history: true } },
		commission_rules: { read: true },
		sys_user: { read: true },
		orders: { read: { history: true } },
		order_lines: { read: { history: true } },
		order_files: { read: { history: true } },
		activities: { read: { history: true }, create: {}, update: {} },
		contacts: {
			read: { history: true },
			create: { fields: ['party', 'name', 'email', 'phone', 'job_title'] },
			// the Kingdee contact changes in Kingdee; only its sync writes it
			update: {
				fields: ['name', 'email', 'phone', 'job_title'],
				where: LOCAL_CONTACT,
				refuse: 'errors.kingdee_contact'
			},
			delete: { where: LOCAL_CONTACT, refuse: 'errors.kingdee_contact' }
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
