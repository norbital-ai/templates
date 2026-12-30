import { policy } from '@norbital-ai/fuselage';
import {
	flowing,
	localContacts,
	ownProfile,
	purchasing,
	pureLinkUpdate
} from '../../service/order_review/+service.js';
import { review, scopedOrders } from '../../service/order_review/io.js';

const own = { order: { is: { direction: { eq: 'purchasing' } } } } as const;
const billed = { direction: { eq: 'purchasing' }, order: { is_null: false } } as const;
/** The open lines of purchase orders, which the stock pages read in full; the sales orders only in sums (`flow`). */
const scheduled = {
	where: { order: { is: { direction: { eq: 'purchasing' }, active: { eq: true } } } }
} as const;
/** A change to the lines or batches of a purchase order, which a commercial manager agrees to first. */
const reviewed = {
	where: own,
	refuse: 'errors.purchasing_scope',
	verdict: function* (_changes: unknown, ctx: Parameters<typeof review>[0]) {
		return yield* review(ctx);
	}
} as const;
/** A purchase order's batches and lines alike. */
const batched = {
	queries: { default: { where: own, history: true }, schedule: scheduled },
	create: reviewed,
	update: reviewed,
	delete: reviewed
} as const;

export default policy({
	description: 'procurement commercial work scoped by order.',
	capabilities: {
		apps: ['dashboard', 'purchasing', 'logistics', 'finance/invoices', 'partners']
	},
	grants: {
		sys_integration: { read: { where: { integration: { eq: 'kingdee' } } } },
		// order owners and logistics handlers
		sys_user: { read: true },
		sys_team: { read: true },
		approval_request: { read: true },
		source_stock_commitments: { read: true },
		source_purchase_orders: { read: { history: true } },
		document_templates: { read: { where: { status: { eq: 'published' } } } },
		transactions: { read: { where: own, history: true } },
		order_amendments: { read: { where: own, history: true } },
		parties: { read: true },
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
		commercial_settings: { read: true },
		pricing_floors: { read: { history: true } },
		contacts: { read: true, ...localContacts },
		orders: {
			// the layers under a purchasing order (its party, lines and documents) are read with it
			read: { where: { direction: { eq: 'purchasing' } }, history: true },
			create: {
				verdict: function* (changes, ctx) {
					const away = changes.findIndex(({ after: row }) => row.direction !== 'purchasing');
					if (away >= 0)
						return yield* ctx.refuse('errors.purchasing_scope', { row: away, field: 'direction' });
					return yield* review(ctx);
				}
			},
			// procurement links its own purchase orders directly; any other edit to an existing PO (unlinked or linked) requires manager approval
			update: {
				verdict: function* (changes, ctx) {
					if (changes.some(({ set }) => set.kingdee_action !== undefined))
						return yield* ctx.refuse('errors.purchasing_scope', { field: 'kingdee_action' });
					yield* scopedOrders(changes, ctx, purchasing, 'errors.purchasing_scope');
					if (pureLinkUpdate(changes)) return ctx.allow();
					return yield* review(ctx);
				}
			}
		},
		order_groups: batched,
		order_lines: {
			...batched,
			queries: {
				...batched.queries,
				planned_payables: { where: own },
				past: { where: own },
				brands: { where: own },
				flow: flowing,
				traded: { where: own },
				logistics: { where: own }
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
		trade_lines: { read: { where: { direction: { eq: 'purchasing' } } } },
		// the invoices of purchase orders: what else a supplier is owed is Finance's
		account_entries: { read: { where: billed }, queries: { unpaid: { where: billed } } },
		user_profiles: { ...ownProfile, queries: { employees: {} } }
	}
});
