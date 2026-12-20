import { policy } from '@norbital-ai/fuselage';
import {
	unlinkedOrders,
	linesOrders,
	memberOf,
	ordersIn,
	ownOrder,
	ownOrGiven,
	ownProfileFields,
	ownSales,
	pureLinkUpdate,
	releaseOnly,
	review,
	reviewRelease,
	scopedOrders
} from '../../lib/order-review.js';
const own = { order: { is: ownOrder } } as const;
const OWN_PROFILE = { user_id: { eq: { var: 'actor.id' } } } as const;
const LOCAL_CONTACT = { primary: { eq: false } } as const;
/** A change to the lines or batches of an own order, which a commercial manager agrees to first. */
const reviewed = {
	where: own,
	refuse: 'errors.sales_scope',
	verdict: function* (_changes: unknown, ctx: Parameters<typeof review>[0]) {
		return yield* review(ctx, 'manager');
	}
} as const;

export default policy({
	description: 'sales commercial work scoped by order.',
	// Analysis is a manager's: a salesperson works from the dashboard, partners, their own orders and the warehouse
	capabilities: {
		apps: [
			'operations/dashboard',
			'operations/partners',
			'operations/trade',
			'operations/warehouse'
		],
		automations: ['ask_for_goods']
	},
	grants: {
		sys_integration: { read: { where: { integration: { eq: 'kingdee' } } } },
		sys_user: {
			// themselves, and the Logistics staff an order's logistics handler names
			read: {
				where: {
					or: [
						{ id: { eq: { var: 'actor.id' } } },
						{ team: { is: { policies: { has: 'logistics' } } } }
					]
				}
			}
		},
		source_stock_commitments: { read: true },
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
		credit_releases: {
			read: { where: own, history: true },
			update: {
				fields: [
					'approval_status',
					'route',
					'proposed_limit',
					'reason',
					'ageing_note',
					'audit_asked_at'
				],
				verdict: function* (changes, ctx) {
					const orderIds = changes.flatMap(({ before }) => (before.order ? [before.order] : []));
					if (
						orderIds.length !== changes.length ||
						!(yield* ordersIn(ctx, orderIds, ownSales(ctx)))
					)
						return yield* ctx.refuse('errors.sales_scope');
					return yield* reviewRelease(changes, ctx, 'crc', 'manager');
				}
			}
		},
		commercial_settings: { read: true },
		pricing_floors: { read: { history: true } },
		commission_rules: { read: true },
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
		orders: {
			// the layers under an own order (its party, lines and documents) are read with it
			read: {
				where: ownOrder,
				history: true
			},
			create: {
				verdict: function* (changes, ctx) {
					const away = changes.findIndex(
						({ after: row }) =>
							row.direction !== 'sales' || (row.owner !== undefined && row.owner !== memberOf(ctx))
					);
					if (away >= 0)
						return yield* ctx.refuse('errors.sales_scope', { row: away, field: 'direction' });
					return yield* review(ctx, 'manager');
				}
			},
			update: {
				verdict: function* (changes, ctx) {
					yield* scopedOrders(changes, ctx, ownSales(ctx), 'errors.sales_scope');
					// Linking an approved draft executes directly; any other edit to an existing SO (unlinked or linked) requires manager approval.
					if (pureLinkUpdate(changes)) return ctx.allow();
					return yield* review(ctx, 'manager');
				}
			},
			// an own unlinked order is deleted once a commercial manager agrees
			delete: {
				verdict: function* (changes, ctx) {
					const befores = changes.map(({ before }) => before);
					const away = befores.findIndex((order) => !ownSales(ctx)(order));
					if (away >= 0) return yield* ctx.refuse('errors.sales_scope', { row: away });
					const sealed = unlinkedOrders(befores);
					return sealed >= 0
						? yield* ctx.refuse('errors.order_sealed', { row: sealed })
						: yield* review(ctx, 'manager');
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
			// Any line addition, edit or deletion on an existing SO requires manager approval.
			create: reviewed,
			update: {
				verdict: function* (changes, ctx) {
					const orders = yield* linesOrders(
						ctx,
						changes.map(({ before }) => before.order)
					);
					if (
						orders.length !== new Set(changes.map(({ before }) => before.order)).size ||
						!ownOrGiven(changes, orders, ownSales(ctx))
					)
						return yield* ctx.refuse('errors.sales_scope');
					// letting go of reserved goods takes effect at once; any other edit of a line goes to a manager
					if (releaseOnly(changes)) return ctx.allow();
					return yield* review(ctx, 'manager');
				}
			},
			delete: reviewed
		},
		order_files: {
			read: { where: own, history: true },
			create: { where: own, refuse: 'errors.sales_scope' }
		},
		activities: {
			read: { where: own, history: true },
			create: { where: own, refuse: 'errors.sales_scope' },
			update: { where: own, refuse: 'errors.sales_scope' }
		},
		source_payments: { read: { where: own, history: true } },
		trade_lines: { outputs: { commercial: { where: own } } },
		account_entries: { read: { where: own } },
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
