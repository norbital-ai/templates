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

const activeOrderWhere = { order: { is: { active: { eq: true } } } } as const;
/** The lines and batches of purchase orders and of the manager's own sales orders. */
const writable = {
	where: { order: { is: { or: [{ direction: { eq: 'purchasing' } }, ownOrder] } } },
	refuse: 'errors.manager_own_so_only'
} as const;

export default policy({
	audience: 'member',
	description:
		'Commercial manager: full commercial visibility across all orders and ledgers, approval authority, and direct edits on purchasing and own sales orders.',
	grants: {
		sys_integration: { read: { where: { integration: { eq: 'kingdee' } } } },
		// order owners, commission salespeople and logistics handlers
		sys_user: { read: true },
		sys_team: { read: true },
		approval_request: { read: true },
		source_lot_costs: { read: true },
		source_stock_commitments: { read: true },
		document_templates: { read: { where: { status: { eq: 'published' } } } },
		transactions: { read: { history: true } },
		order_amendments: { read: { history: true } },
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
		settlements: { read: { history: true }, update: { fields: ['archived'] } },
		packagings: { read: true },
		brands: { read: true },
		brand_assignments: { read: true },
		products: { read: true },
		warehouses: { read: true, update: { fields: ['address_override'] } },
		logistics_carriers: { crud: true, read: { history: true } },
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
			read: { history: true },
			queries: { ledger: {} },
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
			queries: { default: { history: true }, schedule: { where: activeOrderWhere }, logistics: {} },
			create: writable,
			update: writable,
			delete: writable
		},
		order_lines: {
			queries: {
				default: { history: true },
				schedule: { where: activeOrderWhere },
				unbilled_orders: {},
				brands: {},
				past: {},
				flow: flowing,
				traded: {},
				unpriced: {},
				logistics: {}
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
			read: { history: true },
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
		order_files: { read: { history: true }, create: {} },
		activities: { read: { history: true }, create: {}, update: {} },
		contacts: { read: { history: true }, ...localContacts },
		source_payments: { read: { history: true } },
		account_entries: { read: true, queries: { unpaid: {} } },
		source_purchase_orders: { read: { history: true } },
		trade_lines: { read: true },
		user_profiles: { crud: true, read: { history: true }, queries: { employees: {} } }
	}
});
