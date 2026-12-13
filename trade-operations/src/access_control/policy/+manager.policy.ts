import { policy } from '@norbital-ai/fuselage';
import { review } from '../../lib/order-review.js';

const LOCAL_CONTACT = { primary: { eq: false } } as const;

export default policy({
	description: 'Commercial manager with both sales and purchasing access.',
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
		// order owners, commission salespeople and logistics handlers
		sys_user: { read: true },
		source_lot_costs: { read: true },
		source_stock_commitments: { read: true },
		source_purchase_lines: { read: true },
		document_templates: { read: { where: { status: { eq: 'published' } } } },
		transactions: { read: { history: true } },
		commission_payouts: { read: { history: true }, create: {} },
		commission_statements: { read: { history: true }, create: {} },
		parties: {
			read: { history: true },
			// related_party belongs to Finance; managers maintain partner profile locally and propose credit limit adjustments with Finance approval
			update: {
				fields: [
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
					return creditChanged ? yield* review(ctx, 'finance') : ctx.allow();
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
						: yield* review(ctx, 'finance');
				}
			}
		},
		commercial_settings: { read: true },
		pricing_floors: { read: { history: true } },
		commission_rules: { read: true },
		orders: {
			read: { history: true },
			create: {},
			update: {
				moves: 'all',
				verdict: function* (changes, ctx) {
					return changes.some(({ set }) => set.reviewed === true)
						? yield* review(ctx, 'manager')
						: ctx.allow();
				}
			},
			delete: {
				where: { status: { eq: 'draft' }, archived: { eq: false } },
				refuse: 'errors.order_sealed'
			}
		},
		order_lines: {
			read: { history: true },
			create: {},
			update: {},
			delete: {}
		},
		order_files: { read: { history: true }, create: {} },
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
		source_payments: { read: { history: true } },
		source_receivables: { read: { history: true } },
		source_payables: { read: { history: true } },
		source_purchase_orders: { read: { history: true } },
		source_sales_lines: { read: { history: true } },
		user_profiles: { crud: true, read: { history: true } }
	}
});
