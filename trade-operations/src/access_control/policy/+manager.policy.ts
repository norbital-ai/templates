import { policy } from '@norbital-ai/fuselage';
import {
	flowing,
	localContacts,
	managerWritableOrder,
	memberOf,
	ownOrder,
	releaseFields,
	unlinkedOrders
} from '../../service/order_review/+service.js';
import { assessLineUpdate, reviewRelease, scopedOrders } from '../../service/order_review/io.js';

// A manager's sales orders are their team's and those of every team under it: the team graph says who answers to
// whom, and a salesperson still reads only their own. Purchasing is the managers' own desk.
const teamMember = { team: { in: { var: 'actor.team_tree' } } } as const;
const teamOrder = {
	or: [{ direction: { eq: 'purchasing' } }, { owner: { is: teamMember } }]
} as const;
const team = { order: { is: teamOrder } } as const;
/** The open lines of those orders, which the stock pages read in full; the other teams' only in sums (`flow`). */
const scheduled = { where: { order: { is: { ...teamOrder, active: { eq: true } } } } } as const;
/** The lines and batches of purchase orders and of the manager's own sales orders. */
const writable = {
	where: { order: { is: { or: [{ direction: { eq: 'purchasing' } }, ownOrder] } } },
	refuse: 'errors.manager_own_so_only'
} as const;

export default policy({
	description:
		'Commercial manager: the sales orders of their team and of every team under it, and all purchasing.',
	capabilities: {
		apps: ['dashboard', 'sales', 'purchasing', 'logistics', 'finance', 'partners', 'reports'],
		automations: ['give_targets', 'give_reserved', 'team_day', 'month_commission']
	},
	grants: {
		sys_integration: { read: { where: { integration: { eq: 'kingdee' } } } },
		// order owners, commission salespeople and logistics handlers
		sys_user: { read: true },
		sys_team: { read: true },
		approval_request: { read: true },
		source_lot_costs: { read: true },
		source_stock_commitments: { read: true },
		document_templates: { read: { where: { status: { eq: 'published' } } } },
		transactions: { read: { where: team, history: true } },
		order_amendments: { read: { where: team, history: true } },
		// a manager sees everyone's commission, whatever team they are in; closing a run is theirs to do or to agree to
		commission_runs: {
			read: { history: true },
			update: { fields: ['status', 'note'], moves: { status: ['draft->closed'] } }
		},
		commission_closings: { read: true },
		commission_statements: { read: true },
		commission_lines: { read: true },
		commission_overrides: { read: { history: true } },
		parties: { read: { history: true } },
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
		commercial_settings: { read: true },
		selling_limits: { read: true },
		pricing_floors: { read: { history: true } },
		commission_rules: { read: true },
		orders: {
			read: { where: teamOrder, history: true },
			queries: { ledger: { where: teamOrder } },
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
			queries: { default: { where: team, history: true }, schedule: scheduled },
			create: writable,
			update: writable,
			delete: writable
		},
		order_lines: {
			queries: {
				default: { where: team, history: true },
				schedule: scheduled,
				planned_payables: { where: team },
				brands: { where: team },
				past: { where: team },
				flow: flowing,
				traded: { where: team },
				logistics: { where: team }
			},
			create: writable,
			update: {
				verdict: function* (changes, ctx) {
					const assessment = yield* assessLineUpdate(ctx, changes, managerWritableOrder(ctx));
					if (assessment.kind === 'outside') return yield* ctx.refuse('errors.manager_own_so_only');
					if (assessment.kind === 'invalid')
						return yield* ctx.refuse(assessment.key, { row: assessment.row, field: 'reserved' });
					return ctx.allow();
				}
			},
			delete: writable
		},
		order_line_purchase_links: {
			read: { where: { sales_line: { is: team } }, history: true },
			create: {
				where: { sales_line: { is: { order: { is: ownOrder } } } },
				refuse: 'errors.manager_own_so_only'
			},
			update: {
				where: { sales_line: { is: { order: { is: ownOrder } } } },
				refuse: 'errors.manager_own_so_only'
			},
			delete: {
				where: { sales_line: { is: { order: { is: ownOrder } } } },
				refuse: 'errors.manager_own_so_only'
			}
		},
		order_files: { read: { where: team, history: true }, create: {} },
		activities: { read: { where: team, history: true }, create: {}, update: {} },
		contacts: { read: { history: true }, ...localContacts },
		source_payments: { read: { where: team, history: true } },
		account_entries: { read: true, queries: { unpaid: {} } },
		source_purchase_orders: { read: { history: true } },
		// every purchase, and the sales of their team
		trade_lines: { read: { where: { or: [{ direction: { eq: 'purchasing' } }, team] } } },
		user_profiles: { crud: true, read: { history: true }, queries: { employees: {} } }
	}
});
