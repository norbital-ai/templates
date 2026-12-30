import { id_of, policy } from '@norbital-ai/fuselage';
import { Schema } from 'effect';
import {
	unlinkedOrders,
	memberOf,
	ownOrder,
	localContacts,
	ownProfile,
	ownSales,
	flowing,
	pureLinkUpdate,
	releaseOnly,
	releaseFields
} from '../../service/order_review/+service.js';
import {
	assessLineUpdate,
	review,
	reviewRelease,
	scopedOrders
} from '../../service/order_review/io.js';
const isOrderId = Schema.is(id_of('orders'));
const own = { order: { is: ownOrder } } as const;
/** The open lines of their own orders, which the stock pages read in full; everyone else's only in sums (`flow`). */
const scheduled = { where: { order: { is: { ...ownOrder, active: { eq: true } } } } } as const;
/** A change to the lines or batches of an own order, which a commercial manager agrees to first. */
const reviewed = {
	where: own,
	refuse: 'errors.sales_scope',
	verdict: function* (_changes: unknown, ctx: Parameters<typeof review>[0]) {
		return yield* review(ctx);
	}
} as const;
/** Their own statement of a commission run whose closing was agreed to. */
const ownPaid = {
	owner: { eq: { var: 'actor.id' } },
	run: { is: { closings: { some: {} } } }
} as const;

export default policy({
	description: 'sales commercial work scoped by order.',
	// Reports are for Finance and Managers; a salesperson works from Dashboard (with My Commission),
	// Sales, Logistics, Credit releases, and Business Partners.
	capabilities: {
		apps: ['dashboard', 'sales', 'logistics', 'finance/credit', 'partners'],
		automations: ['team_day', 'month_commission']
	},
	grants: {
		sys_integration: { read: { where: { integration: { eq: 'kingdee' } } } },
		sys_user: {
			// themselves, Logistics handlers, managers and Finance (for order and credit-release notices)
			read: {
				where: {
					or: [
						{ id: { eq: { var: 'actor.id' } } },
						{ team: { is: { policies: { has: 'logistics' } } } },
						{ team: { is: { policies: { has: 'manager' } } } },
						{ team: { is: { policies: { has: 'finance' } } } }
					]
				}
			}
		},
		sys_team: { read: true },
		approval_request: { read: true },
		source_stock_commitments: { queries: { summary: {} } },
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
		credit_release_orders: { read: { where: own } },
		credit_releases: {
			read: { where: { order_links: { some: { order: { is: ownOrder } } } }, history: true },
			update: {
				fields: releaseFields,
				verdict: function* (changes, ctx) {
					const allOrderIds = [
						...new Set(
							changes.flatMap(({ before }) =>
								before.deliveries.flatMap((d) =>
									d.order !== null && isOrderId(d.order) ? [d.order] : []
								)
							)
						)
					];
					if (allOrderIds.length === 0) return yield* ctx.refuse('errors.sales_scope');
					const orders = yield* ctx.query.orders({
						name: 'row',
						where: { id: { in: allOrderIds } },
						limit: allOrderIds.length
					});
					const mine = new Set(orders.rows.filter(ownSales(ctx)).map((o) => o.id));
					const outside = changes.some(
						({ before }) =>
							!before.deliveries.some(
								(d) => d.order !== null && isOrderId(d.order) && mine.has(d.order)
							)
					);
					if (outside) return yield* ctx.refuse('errors.sales_scope');
					return yield* reviewRelease(changes, ctx);
				}
			}
		},
		commercial_settings: { read: true },
		selling_limits: { read: true },
		pricing_floors: { read: { history: true } },
		// their own commission, once its run is closed; the month so far is worked out for them (`month_commission`)
		commission_runs: { read: { where: { statements: { some: ownPaid } } } },
		commission_closings: { read: { where: { run: { is: { statements: { some: ownPaid } } } } } },
		commission_statements: { read: { where: ownPaid } },
		commission_lines: { read: { where: { statement: { is: ownPaid } } } },
		contacts: { read: { history: true }, ...localContacts },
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
					return yield* review(ctx);
				}
			},
			update: {
				verdict: function* (changes, ctx) {
					if (changes.some(({ set }) => set.kingdee_action !== undefined))
						return yield* ctx.refuse('errors.sales_scope', { field: 'kingdee_action' });
					yield* scopedOrders(changes, ctx, ownSales(ctx), 'errors.sales_scope');
					// Linking an approved draft executes directly; any other edit to an existing SO (unlinked or linked) requires manager approval.
					if (pureLinkUpdate(changes)) return ctx.allow();
					return yield* review(ctx);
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
						: yield* review(ctx);
				}
			}
		},
		order_groups: {
			queries: { default: { where: own, history: true }, schedule: scheduled },
			create: reviewed,
			update: reviewed,
			delete: reviewed
		},
		order_lines: {
			queries: {
				default: { where: own, history: true },
				schedule: scheduled,
				brands: { where: own },
				flow: flowing,
				traded: { where: own },
				logistics: { where: own }
			},
			// Any line addition, edit or deletion on an existing SO requires manager approval.
			create: reviewed,
			update: {
				verdict: function* (changes, ctx) {
					const assessment = yield* assessLineUpdate(ctx, changes, ownSales(ctx));
					if (assessment.kind === 'outside') return yield* ctx.refuse('errors.sales_scope');
					if (assessment.kind === 'invalid')
						return yield* ctx.refuse(assessment.key, { row: assessment.row, field: 'reserved' });
					// Letting go of reserved goods (Release) takes effect at once;
					// reservation transfers (Give) are Commercial Manager-only (even between own orders);
					// Reserve and any other edit of a line go to a commercial manager.
					if (assessment.kind === 'balanced')
						return yield* ctx.refuse('errors.give_manager_only', { field: 'reserved' });
					if (releaseOnly(changes)) return ctx.allow();
					return yield* review(ctx);
				}
			},
			delete: reviewed
		},
		order_line_purchase_links: {
			read: { where: { sales_line: { is: own } }, history: true },
			create: {
				where: { sales_line: { is: own } },
				refuse: 'errors.sales_scope',
				verdict: function* (_changes, ctx) {
					return yield* review(ctx);
				}
			},
			update: {
				where: { sales_line: { is: own } },
				refuse: 'errors.sales_scope',
				verdict: function* (_changes, ctx) {
					return yield* review(ctx);
				}
			},
			delete: {
				where: { sales_line: { is: own } },
				refuse: 'errors.sales_scope',
				verdict: function* (_changes, ctx) {
					return yield* review(ctx);
				}
			}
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
		trade_lines: { queries: { commercial: { where: own } } },
		account_entries: { read: { where: own }, queries: { unpaid: { where: own } } },
		user_profiles: { ...ownProfile, queries: { employees: {} } }
	}
});
