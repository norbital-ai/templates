import { policy } from '@norbital-ai/fuselage';
import {
	anySales,
	linesOrders,
	managerWritableOrder,
	memberOf,
	pureReserveUpdate,
	review,
	scopedOrders,
	unlinkedOrders
} from '../../lib/order-review.js';

const LOCAL_CONTACT = { primary: { eq: false } } as const;

export default policy({
	description: 'Commercial manager with both sales and purchasing access.',
	capabilities: {
		apps: ['operations'],
		automations: [
			'kingdee_order_status',
			'overdue_receivables',
			'receivables_aging',
			'payables_aging',
			'ping_stock_holder'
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
		order_amendments: { read: { history: true } },
		commission_payouts: { read: { history: true }, create: {} },
		commission_statements: { read: { history: true }, create: {} },
		parties: {
			read: { history: true },
			// related_party belongs to Finance; managers maintain partner profile locally
			update: {
				fields: ['tax_id', 'bank_name', 'bank_account', 'profile_notes']
			}
		},
		settlements: { read: true },
		packagings: { read: true },
		brand_logistics: { crud: true, read: { history: true } },
		products: { read: true, update: { fields: ['logistics_handler'] } },
		warehouses: { read: true },
		stock_snapshots: { read: true },
		credit_controls: { read: true },
		stock_balance_history: { read: true },
		credit_snapshots: { read: true },
		credit_releases: {
			read: { history: true },
			update: {
				fields: ['approval_status', 'route', 'proposed_limit', 'reason', 'ageing_note'],
				verdict: function* (changes, ctx) {
					const invalid = changes.findIndex(
						({ before, after }) =>
							before.source_status !== 'blocked' ||
							before.approval_status !== 'none' ||
							after.approval_status !== 'approved'
					);
					return invalid >= 0
						? yield* ctx.refuse('errors.credit_release_approval_only', { row: invalid })
						: yield* review(ctx, 'crc');
				}
			}
		},
		commercial_settings: { read: true },
		pricing_floors: { read: { history: true } },
		commission_rules: { read: true },
		orders: {
			read: { history: true },
			// Managers approve others' SOs and may create/edit/link their own SOs (and POs), never update/link others' SOs.
			create: {
				verdict: function* (changes, ctx) {
					const away = changes.findIndex(
						({ after: row }) =>
							row.direction === 'sales' && row.owner !== undefined && row.owner !== memberOf(ctx)
					);
					return away >= 0
						? yield* ctx.refuse('errors.manager_own_so_only', { row: away, field: 'owner' })
						: ctx.allow();
				}
			},
			update: {
				verdict: function* (changes, ctx) {
					return yield* scopedOrders(
						changes,
						ctx,
						managerWritableOrder(ctx),
						'errors.manager_own_so_only'
					);
				}
			},
			delete: {
				verdict: function* (changes, ctx) {
					const befores = changes.map(({ before }) => before);
					const away = befores.findIndex((order) => !managerWritableOrder(ctx)(order));
					if (away >= 0) return yield* ctx.refuse('errors.manager_own_so_only', { row: away });
					const sealed = unlinkedOrders(befores);
					return sealed >= 0
						? yield* ctx.refuse('errors.order_sealed', { row: sealed })
						: ctx.allow();
				}
			}
		},
		order_groups: {
			outputs: {
				default: { history: true },
				schedule: { where: { order: { is: { active: { eq: true } } } } }
			},
			create: {
				verdict: function* (changes, ctx) {
					const orders = yield* linesOrders(
						ctx,
						changes.map(({ after }) => after.order)
					);
					if (orders.length !== new Set(changes.map(({ after }) => after.order)).size)
						return yield* ctx.refuse('errors.manager_own_so_only');
					return orders.every(managerWritableOrder(ctx))
						? ctx.allow()
						: yield* ctx.refuse('errors.manager_own_so_only');
				}
			},
			update: {
				verdict: function* (changes, ctx) {
					const orders = yield* linesOrders(
						ctx,
						changes.map(({ before }) => before.order)
					);
					if (orders.length !== new Set(changes.map(({ before }) => before.order)).size)
						return yield* ctx.refuse('errors.manager_own_so_only');
					return orders.every(managerWritableOrder(ctx))
						? ctx.allow()
						: yield* ctx.refuse('errors.manager_own_so_only');
				}
			},
			delete: {
				verdict: function* (changes, ctx) {
					const orders = yield* linesOrders(
						ctx,
						changes.map(({ before }) => before.order)
					);
					if (orders.length !== new Set(changes.map(({ before }) => before.order)).size)
						return yield* ctx.refuse('errors.manager_own_so_only');
					return orders.every(managerWritableOrder(ctx))
						? ctx.allow()
						: yield* ctx.refuse('errors.manager_own_so_only');
				}
			}
		},
		order_lines: {
			outputs: {
				default: { history: true },
				schedule: { where: { order: { is: { active: { eq: true } } } } }
			},
			create: {
				verdict: function* (changes, ctx) {
					const orders = yield* linesOrders(
						ctx,
						changes.map(({ after }) => after.order)
					);
					if (orders.length !== new Set(changes.map(({ after }) => after.order)).size)
						return yield* ctx.refuse('errors.manager_own_so_only');
					return orders.every(managerWritableOrder(ctx))
						? ctx.allow()
						: yield* ctx.refuse('errors.manager_own_so_only');
				}
			},
			update: {
				verdict: function* (changes, ctx) {
					const orders = yield* linesOrders(
						ctx,
						changes.map(({ before }) => before.order)
					);
					if (orders.length !== new Set(changes.map(({ before }) => before.order)).size)
						return yield* ctx.refuse('errors.manager_own_so_only');
					if (pureReserveUpdate(changes) && orders.every(anySales)) return ctx.allow();
					return orders.every(managerWritableOrder(ctx))
						? ctx.allow()
						: yield* ctx.refuse('errors.manager_own_so_only');
				}
			},
			delete: {
				verdict: function* (changes, ctx) {
					const orders = yield* linesOrders(
						ctx,
						changes.map(({ before }) => before.order)
					);
					if (orders.length !== new Set(changes.map(({ before }) => before.order)).size)
						return yield* ctx.refuse('errors.manager_own_so_only');
					return orders.every(managerWritableOrder(ctx))
						? ctx.allow()
						: yield* ctx.refuse('errors.manager_own_so_only');
				}
			}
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
