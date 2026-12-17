import { policy } from '@norbital-ai/fuselage';
import { ownProfileFields, review } from '../../lib/order-review.js';

const OWN_PROFILE = { user_id: { eq: { var: 'actor.id' } } } as const;

export default policy({
	description:
		'Credit Risk Control (Finance): reviews customer credit limits and AR ageing, records ageing notes, and performs first-line credit release approval before Sales Manager sign-off.',
	capabilities: {
		apps: ['operations'],
		automations: ['overdue_receivables', 'receivables_aging']
	},
	grants: {
		sys_integration: { read: { where: { integration: { eq: 'kingdee' } } } },
		sys_user: { read: true },
		brand_logistics: { read: true },
		source_stock_commitments: { read: true },
		document_templates: { read: { where: { status: { eq: 'published' } } } },
		transactions: { read: { history: true } },
		source_payments: { read: { history: true } },
		source_sales_lines: { read: { history: true } },
		source_receivables: { read: { history: true } },
		parties: { read: { history: true } },
		settlements: { read: true },
		packagings: { read: true },
		products: { read: true },
		warehouses: { read: true },
		stock_snapshots: { read: true },
		stock_balance_history: { read: true },
		credit_snapshots: { read: true },
		credit_controls: { read: true },
		credit_releases: {
			read: { history: true },
			update: {
				fields: ['approval_status', 'route', 'proposed_limit', 'reason', 'ageing_note'],
				verdict: function* (changes, ctx) {
					// CRC may record an AR ageing / credit verification note directly on an open blocked release.
					const noteOnly = changes.every(({ before, set }) => {
						const keys = Object.keys(set);
						return (
							before.source_status === 'blocked' &&
							before.approval_status === 'none' &&
							keys.length === 1 &&
							keys[0] === 'ageing_note'
						);
					});
					if (noteOnly) return ctx.allow();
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
				schedule: { where: { order: { is: { active: { eq: true } } } } }
			}
		},
		order_amendments: { read: { history: true } },
		order_files: { read: { history: true } },
		activities: { read: { history: true }, create: {}, update: {} },
		contacts: { read: { history: true } },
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
