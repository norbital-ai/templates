import {
	defaultDeliveryAddress,
	deliveryOn,
	isSelfPickupTerms,
	orderTrade,
	warehousePlace,
	type OrderTrade
} from '../../../lib/order-trade.js';
import { kingdeeEnded } from '../../../lib/order-review.js';
import {
	logisticsDocument,
	logisticsLine,
	logisticsOrder,
	logisticsParty
} from '../../../lib/logistics.js';
import { commissionRule, commissionRuleFields } from '../../../lib/commission-expressions.js';
import {
	orderMapping,
	orderSetup,
	orderSetupMessage
} from '../../../integration/kingdee/configuration.js';
import { model, type Id, type Row, type StoredRow, type WriteCtx } from '@norbital-ai/fuselage';
import { Effect } from 'effect';
import {
	floorFor,
	floorNetInUnit,
	quoteBelowFloor,
	scopedFloors
} from '../../../lib/commercial.js';
import {
	printValueKind,
	orderedPrintValues,
	validPrintValues
} from '../../../lib/print-details.js';
const commissionShape = {
	kind: 'object',
	fields: {
		engine_version: { kind: 'text', optional: true },
		eligibility_expression: { kind: 'text', optional: true },
		amount_expression: { kind: 'text', optional: true },
		parameters: {
			kind: 'object',
			fields: { name: { kind: 'text' }, value: { kind: 'text' } },
			optional: true,
			many: true
		},
		rule_id: {
			kind: 'text'
		},
		effective_on: {
			kind: 'text'
		},
		currency: {
			kind: 'text'
		},
		basis_unit: {
			kind: 'text'
		},
		fixed_rate: {
			kind: 'text'
		},
		spread_pct: {
			kind: 'text'
		}
	}
} as const;
const terms = [
	'direction',
	'party',
	'owner',
	'warehouse',
	'ordered_on',
	'print_values',
	'currency',
	'tax_inclusive',
	'valid_until',
	'payment_terms',
	'trade',
	'payment_method',
	'buyer_contact',
	'customer_po_no',
	'delivery_address',
	'logistics_handler',
	'contract_remarks',
	'ai_remarks'
] as const;
/** The teams holding `logistics`: their active members are the only people an order's logistics handler may name. */
const logisticsTeams = { where: { policies: { has: 'logistics' } }, fields: ['id'] } as const;
const logisticsStaff = (
	users: readonly Pick<Row<'sys_user'>, 'id' | 'team' | 'active'>[],
	teams: readonly Pick<Row<'sys_team'>, 'id'>[],
	id: Id<'sys_user'>
) => users.some((u) => u.id === id && u.active && teams.some((team) => team.id === u.team));
const noStaff = { sys_user: { rows: [] }, sys_team: { rows: [] } } as const;
/** The handlers a write names and the teams holding `logistics`: read only when it names one. */
const staffOf = (ctx: WriteCtx<'orders'>, handlers: readonly Id<'sys_user'>[]) =>
	handlers.length
		? ctx.query({
				sys_user: {
					where: { id: { in: [...new Set(handlers)] } },
					fields: ['team', 'active'],
					limit: handlers.length
				},
				sys_team: logisticsTeams
			})
		: Effect.succeed(noStaff);
/** A remark or archive change: it touches no commercial term, line or status. */
const metadataOnly = (set: object) =>
	Object.keys(set).every((key) => ['contract_remarks', 'ai_remarks', 'archived'].includes(key));
// what `admitParty`, the places and the floors read of an order's party and warehouse
const partyFields = ['active', 'kind', 'source', 'name', 'address'] as const;
const warehouseFields = ['name', 'address', 'active', 'source', 'group_code'] as const;
// a synced order's Kingdee-mirrored header fields: editable while active; synced via Kingdee versioning
const kingdeeHeader = ['party', 'currency', 'ordered_on', 'owner', 'payment_terms'] as const;
// what a line is priced against: a change re-prices a draft's lines (and a synced order's, which Kingdee then takes)
const pricingBasis = ['party', 'warehouse', 'currency', 'tax_inclusive', 'ordered_on'] as const;
/** The party and warehouse an order names must be active, match its direction, and share the party's ledger. */
const admitParty = Effect.fnUntraced(function* <
	P extends Pick<StoredRow<'parties'>, 'active' | 'kind' | 'source' | 'name' | 'address'>
>(
	ctx: WriteCtx<'orders'>,
	party: P | undefined,
	direction: Row<'orders'>['direction'],
	warehouse: Pick<StoredRow<'warehouses'>, 'source'> | undefined
) {
	if (!party || !party.active)
		return yield* ctx.refuse('errors.party_inactive', { field: 'party' });
	if (party.kind !== 'both' && party.kind !== (direction === 'sales' ? 'customer' : 'supplier'))
		return yield* ctx.refuse('errors.party_direction', { field: 'party' });
	if (warehouse && warehouse.source !== party.source)
		return yield* ctx.refuse('errors.ledger_mismatch', { field: 'warehouse' });
	return party;
});
type Contact = Pick<StoredRow<'contacts'>, 'id' | 'party' | 'primary'>;
/** The contact an order's buyer is: one of its party's, by default the party's Kingdee contact. */
const buyerOf = (contacts: readonly Contact[], party: Id<'parties'>) =>
	contacts.find((c) => c.party === party && c.primary)?.id ?? null;
/** The contacts a batch of orders can name: each party's Kingdee contact and each buyer contact set. */
const buyersRead = (parties: readonly Id<'parties'>[], named: readonly Id<'contacts'>[]) =>
	({
		where: {
			or: [{ party: { in: [...parties] }, primary: { eq: true } }, { id: { in: [...named] } }]
		},
		fields: ['party', 'primary'],
		// a party Kingdee keeps as customer and supplier has a contact from each
		limit: Math.max(1, 2 * parties.length + named.length)
	}) as const;
/** Follow the previous party or warehouse default until the writer supplies their own place. */
function defaultPlaces(
	direction: Row<'orders'>['direction'],
	trade: OrderTrade,
	address: string | null | undefined,
	set: { trade?: OrderTrade; delivery_address?: string | null },
	before: { warehouse?: string | null | undefined; deliveryAddress?: string | null | undefined },
	after: { warehouse?: string | null | undefined; deliveryAddress?: string | null | undefined }
) {
	const foreignPlace =
		trade.kind === 'foreign'
			? (() => {
					const site = direction === 'sales' ? 'place_of_loading' : 'place_of_delivery';
					const current = direction === 'sales' ? trade.place_of_loading : trade.place_of_delivery;
					return after.warehouse !== undefined &&
						!(set.trade && Object.hasOwn(set.trade, site) && current == null) &&
						(!current || current === before.warehouse)
						? { trade: { ...trade, [site]: after.warehouse } }
						: {};
				})()
			: {};
	return {
		...foreignPlace,
		...(set.delivery_address === undefined &&
		after.deliveryAddress !== undefined &&
		(!address || address === before.deliveryAddress)
			? { delivery_address: after.deliveryAddress }
			: {})
	};
}

export default model('orders', {
	description: 'models.orders.description',
	record_label: 'record.number',
	fields: {
		freight_treatment: { kind: 'enum', values: ['deduct', 'include'], default: 'deduct' },
		number: {
			kind: 'seq',
			pattern: 'TR-{yyyy}-{0000}'
		},
		direction: {
			kind: 'enum',
			values: ['sales', 'purchasing']
		},
		party: { kind: 'ref', to: 'parties', inverse: 'orders' },
		owner: { kind: 'ref', to: 'sys_user', default: { var: 'actor.id' } },
		warehouse: { kind: 'ref', to: 'warehouses', optional: true },
		ledger: { kind: 'ref', to: 'sys_integration', where: { integration: { eq: 'kingdee' } } },
		source_order_key: { kind: 'text', optional: true, hidden: true },
		archived: { kind: 'bool', default: false },
		/** Sent to or mirrored from Kingdee; once linked, the order and its Kingdee SO or PO stay in step. */
		linked: { kind: 'bool', default: false },
		/** Active operational order: neither locally archived nor voided/closed in Kingdee. */
		active: {
			kind: 'bool',
			computed:
				'!archived && coalesce(json_text(kingdee, "status"), "") != "void" && coalesce(json_text(kingdee, "closed"), "false") != "true"'
		},
		ordered_on: {
			kind: 'date',
			default: { var: 'today' }
		},
		currency: {
			kind: 'currency'
		},
		tax_inclusive: {
			kind: 'bool',
			default: false
		},
		valid_until: { kind: 'date', optional: true },
		// Kingdee's settlement method (结算方式), written to the SO or PO
		payment_terms: {
			kind: 'ref',
			to: 'settlements',
			optional: true,
			where: { active: { eq: true } }
		},
		trade: { kind: 'json', shape: orderTrade, default: { kind: 'domestic' } },
		payment_method: { kind: 'enum', values: ['wire_transfer', 'acceptance_bill'], optional: true },
		// one of the party's contacts: its name, phone and email print on the documents
		buyer_contact: { kind: 'ref', to: 'contacts', optional: true },
		// the buyer's own reference for this order (需方合同号)
		customer_po_no: { kind: 'text', optional: true },
		delivery_address: { kind: 'text', optional: true },
		// the seller's own logistics staff; it prints in the contract's signature block
		logistics_handler: {
			kind: 'ref',
			to: 'sys_user',
			optional: true,
			where: { active: { eq: true } }
		},
		contract_remarks: {
			kind: 'text',
			optional: true,
			was: 'notes'
		},
		ai_remarks: {
			kind: 'text',
			optional: true
		},
		print_values: printValueKind,
		party_name: {
			kind: 'text',
			optional: true
		},
		net: {
			kind: 'sum',
			of: 'lines.net'
		},
		tax: {
			kind: 'sum',
			of: 'lines.tax'
		},
		total: {
			kind: 'sum',
			of: 'lines.total'
		},
		// Count lines, never add quantities across unrelated units.
		open_line_count: { kind: 'count', of: 'lines', where: { remaining_quantity: { gt: '0' } } },
		unreported_line_count: {
			kind: 'count',
			of: 'lines',
			where: { remaining_quantity: { is_null: true } }
		},
		line_count: {
			kind: 'count',
			of: 'lines'
		},
		// the commission rule in force on the order date, stamped when it syncs: a later rule edit leaves it be
		commission: {
			hidden: true,
			kind: 'json',
			optional: true,
			shape: commissionShape
		},
		// the Kingdee account set and branch a synced order is written to
		write_target: {
			hidden: true,
			kind: 'json',
			optional: true,
			shape: { kind: 'object', fields: { account: { kind: 'text' }, branch: { kind: 'text' } } }
		},
		// The last SO or PO observation. The source department can differ from a member's default.
		kingdee: {
			hidden: true,
			kind: 'json',
			optional: true,
			shape: {
				kind: 'object',
				fields: {
					fid: { kind: 'text' },
					reference: { kind: 'text' },
					version: { kind: 'text' },
					status: { kind: 'enum', values: ['draft', 'issued', 'void'] },
					closed: { kind: 'bool' },
					employee_id: { kind: 'text', optional: true },
					department_id: { kind: 'text', optional: true },
					owner_verified: { kind: 'bool', optional: true },
					exchange_rate: { kind: 'text' }
				}
			}
		},
		// the Kingdee SO's FInterID, filterable: a sync reads only the orders a Kingdee window names
		kingdee_fid: { kind: 'text', computed: 'json_text(kingdee, "fid")' }
	},
	outputs: {
		default: {
			fields: 'all',
			party: { fields: 'all' },
			commission_payouts: { fields: ['paid_at', 'sequence', 'allocations'] },
			ledger: { fields: ['name', 'active', 'status'] },
			payment_terms: { fields: ['code', 'name', 'active'] },
			buyer_contact: { fields: ['name', 'phone', 'email'] },
			warehouse: { fields: ['name', 'address', 'group_code'] },
			// documents print each product's code, brand, origin and line packaging
			lines: {
				fields: 'all',
				product: { fields: ['source_number', 'brand', 'brand_en', 'producing_area'] },
				packaging: { fields: ['name'] }
			},
			transactions: { fields: 'all' }
		},
		logistics: {
			fields: logisticsOrder,
			party: { fields: logisticsParty },
			lines: {
				fields: logisticsLine,
				packaging: { fields: ['name'] }
			},
			transactions: { fields: logisticsDocument },
			warehouse: { fields: ['name', 'address'] }
		}
	},
	constraints: {
		natural_key: { unique: ['source_order_key'], import_key: true }
	},
	indexes: {
		search: { text: ['number', 'party_name'] },
		by_direction_linked_date: { on: ['direction', 'linked', 'ordered_on'] },
		by_party: { on: ['party'] },
		by_owner: { on: ['owner'] },
		by_active_direction: { on: ['direction', 'active', 'linked'] },
		by_ledger_kingdee_fid: { on: ['ledger', 'kingdee_fid'] }
	},
	create: {
		// each line prices itself in its own `create.transform`, after this one
		fields: [
			...terms,
			'source_order_key',
			'linked',
			'ledger',
			'write_target',
			'kingdee',
			'party_name'
		],
		lines: {
			fields: [
				'product',
				'quantity',
				'unit_price',
				'discount_pct',
				'tax_rate',
				'packaging',
				'purchase_order_no',
				'print_values',
				'line_key',
				'source_entry_id'
			]
		},
		filled: { fields: ['ledger'], lines: { fields: ['unit_price', 'tax_rate'] } },
		transform: function* (changes, ctx) {
			if (ctx.approving) return changes.map(({ set }) => set);
			// the Kingdee read brings an SO created there in as it stands
			if (ctx.actor.kind === 'system' && 'sync' in ctx.actor.by)
				return changes.map(({ set }) => set);
			if (
				changes.some(
					({ after, set }) =>
						after.linked !== false ||
						set.write_target ||
						set.kingdee ||
						set.ledger ||
						set.party_name
				)
			)
				return yield* ctx.refuse('errors.save_before_confirm');
			const rows = changes.map(({ after }) => after);
			const partyIds = [...new Set(rows.flatMap((r) => (r.party ? [r.party] : [])))];
			const warehouseIds = [...new Set(rows.flatMap((r) => r.warehouse ?? []))];
			const settlementIds = [...new Set(rows.flatMap((r) => r.payment_terms ?? []))];
			const [
				{ parties, warehouses, contacts, settlements },
				{ sys_user: handlers, sys_team: teams }
			] = yield* Effect.all(
				[
					ctx.query({
						parties: {
							where: { id: { in: partyIds } },
							fields: partyFields,
							limit: Math.max(1, partyIds.length)
						},
						warehouses: {
							where: { id: { in: warehouseIds } },
							fields: warehouseFields,
							limit: Math.max(1, warehouseIds.length)
						},
						contacts: buyersRead(
							partyIds,
							rows.flatMap((r) => r.buyer_contact ?? [])
						),
						settlements: {
							where: { id: { in: settlementIds } },
							fields: ['name'],
							limit: Math.max(1, settlementIds.length)
						}
					}),
					staffOf(
						ctx,
						rows.flatMap((r) => r.logistics_handler ?? [])
					)
				],
				{ concurrency: 'unbounded' }
			);
			const settlementNameById = new Map(settlements.rows.map((s) => [s.id, s.name]));
			const out = [];
			for (const { after: row, set } of changes) {
				if (row.print_values && !validPrintValues(row.print_values))
					return yield* ctx.refuse('errors.print_values_invalid', { field: 'print_values' });
				// Kingdee takes no order without its settlement method, so an order starts with one
				if (!row.payment_terms)
					return yield* ctx.refuse('errors.payment_terms_required', { field: 'payment_terms' });
				if (
					row.logistics_handler &&
					!logisticsStaff(handlers.rows, teams.rows, row.logistics_handler)
				)
					return yield* ctx.refuse('errors.logistics_handler', { field: 'logistics_handler' });
				const warehouse = warehouses.rows.find((w) => w.id === row.warehouse);
				const party = yield* admitParty(
					ctx,
					parties.rows.find((p) => p.id === row.party),
					row.direction,
					warehouse
				);
				if (
					row.buyer_contact &&
					!contacts.rows.some((c) => c.id === row.buyer_contact && c.party === row.party)
				)
					return yield* ctx.refuse('errors.contact_party', { field: 'buyer_contact' });
				const place = warehousePlace(warehouse);
				const deliveryDefault = defaultDeliveryAddress(row.direction, {
					warehouse: place,
					partyAddress: party.address,
					selfPickup: isSelfPickupTerms(settlementNameById.get(row.payment_terms))
				});
				out.push({
					...set,
					...(row.print_values ? { print_values: orderedPrintValues(row.print_values) } : {}),
					...defaultPlaces(
						row.direction,
						row.trade ?? { kind: 'domestic' },
						row.delivery_address,
						set,
						{},
						{
							...(place !== null ? { warehouse: place } : {}),
							...(deliveryDefault !== null ? { deliveryAddress: deliveryDefault } : {})
						}
					),
					...(set.buyer_contact === undefined
						? { buyer_contact: buyerOf(contacts.rows, row.party) }
						: {}),
					source_order_key: row.source_order_key ?? crypto.randomUUID(),
					ledger: party.source,
					party_name: party.name
				});
			}
			return out;
		}
	},
	update: {
		// the last three are the transform's own; the Kingdee read writes them for an SO that moves customer or arrives
		fields: [
			...terms,
			'linked',
			'archived',
			'source_order_key',
			'kingdee',
			'party_name',
			'commission',
			'freight_treatment'
		],
		lines: {
			fields: [
				'product',
				'quantity',
				'unit_price',
				'discount_pct',
				'tax_rate',
				'packaging',
				'purchase_order_no',
				'print_values'
			]
		},
		transform: function* (changes, ctx) {
			if (ctx.approving) return changes.map(({ set }) => set);
			// the Kingdee read writes what the SO holds; the guarded status automation mirrors explicit Kingdee status transitions
			if (
				ctx.actor.kind === 'system' &&
				('sync' in ctx.actor.by ||
					('automation' in ctx.actor.by &&
						ctx.actor.by.automation === 'kingdee_order_status' &&
						changes.every(({ set }) => Object.keys(set).every((k) => k === 'kingdee'))))
			)
				return changes.map(({ set }) => set);
			if (
				changes.some(
					({ before }) => !before.linked && before.source_order_key?.startsWith('kingdee:')
				)
			)
				return yield* ctx.refuse('errors.evidence_sealed');
			// a title, note or archive change reads no party, warehouse or line
			const priced = changes.filter(({ set }) => !metadataOnly(set));
			const ids = priced.map((c) => c.before.id);
			const partyIds = [
				...new Set(
					priced.flatMap(({ before, after }) => [
						...(before.party ? [before.party] : []),
						...(after.party ? [after.party] : [])
					])
				)
			];
			const warehouseIds = [
				...new Set(
					priced.flatMap(({ before, after }) => [
						...(before.warehouse ? [before.warehouse] : []),
						...(after.warehouse ? [after.warehouse] : [])
					])
				)
			];
			// unlinked -> linked: the order goes to Kingdee (its ledger) under the rule in force
			const confirming = changes.flatMap(({ before, after }) =>
				!before.linked && after.linked ? [before] : []
			);
			const amending = changes.flatMap(({ before, set, after }) =>
				before.linked &&
				before.write_target &&
				((set.owner !== undefined && set.owner !== before.owner) ||
					(set.currency !== undefined && set.currency !== before.currency) ||
					(set.payment_terms !== undefined && set.payment_terms !== before.payment_terms))
					? [after]
					: []
			);
			const settlementIds = [
				...new Set([
					...priced.flatMap(({ before, after }) => [
						...(before.payment_terms ? [before.payment_terms] : []),
						...(after.payment_terms ? [after.payment_terms] : [])
					]),
					...[...confirming, ...amending].flatMap((order) =>
						order.payment_terms ? [order.payment_terms] : []
					)
				])
			];
			const ledgerIds = [...new Set([...confirming, ...amending].map((order) => order.ledger))];
			const ownerIds = [...new Set([...confirming, ...amending].map((order) => order.owner))];
			const [
				{
					parties,
					order_lines: lines,
					commercial_settings: settings,
					commission_rules: rules,
					warehouses,
					contacts,
					sys_integration: ledgers,
					settlements,
					user_profiles: profiles
				},
				{ sys_user: handlers, sys_team: teams }
			] = yield* Effect.all(
				[
					ctx.query({
						commission_rules: {
							where: {
								active: { eq: true },
								code: { eq: 'default' },
								currency: { in: [...new Set(confirming.map((order) => order.currency))] }
							},
							fields: commissionRuleFields,
							order_by: { effective_on: 'desc' },
							limit: 1000
						},
						parties: {
							where: { id: { in: partyIds } },
							fields: partyFields,
							limit: Math.max(1, partyIds.length)
						},
						order_lines: {
							where: { order: { in: ids } },
							fields: [
								'order',
								'revision',
								'product',
								'quantity',
								'unit',
								'unit_price',
								'shipped_quantity',
								'discount_pct',
								'tax_rate'
							]
						},
						commercial_settings: {
							where: { code: { eq: 'default' } },
							fields: ['floor_rule', 'freight_treatment'],
							limit: 1
						},
						warehouses: {
							where: { id: { in: warehouseIds } },
							fields: warehouseFields,
							limit: Math.max(1, warehouseIds.length)
						},
						contacts: buyersRead(
							partyIds,
							priced.flatMap(({ after }) => after.buyer_contact ?? [])
						),
						settlements: {
							where: { id: { in: settlementIds } },
							fields: ['code', 'name', 'active'],
							limit: Math.max(1, settlementIds.length)
						},
						sys_integration: {
							where: { id: { in: ledgerIds }, integration: { eq: 'kingdee' } },
							fields: ['configuration'],
							limit: Math.max(1, ledgerIds.length)
						},
						user_profiles: {
							where: { user_id: { in: ownerIds } },
							fields: ['user_id', 'kingdee_employee_id', 'kingdee_department_id'],
							limit: Math.max(1, ownerIds.length)
						}
					}),
					staffOf(
						ctx,
						changes.flatMap(({ set }) => set.logistics_handler ?? [])
					)
				],
				{ concurrency: 'unbounded' }
			);
			const config = settings.rows[0];
			// what a confirmation checks: each line's product still active and, under `refuse`, at or above its floor
			const byOrder = Map.groupBy(lines.rows, (line) => line.order);
			const confirmingLines = confirming.flatMap((order) => byOrder.get(order.id) ?? []);
			const byWarehouse = new Map(warehouses.rows.map((row) => [row.id, row]));
			const byOwner = new Map(profiles.rows.map((row) => [row.user_id, row]));
			const termsById = new Map(
				settlements.rows.filter((row) => row.active).map((row) => [row.id, row.code])
			);
			const settlementNameById = new Map(settlements.rows.map((row) => [row.id, row.name]));
			const byLedger = new Map(ledgers.rows.map((row) => [row.id, orderSetup(row.configuration)]));
			const confirmingProducts = [...new Set(confirmingLines.map((line) => line.product))];
			const [{ products }, floors] = yield* Effect.all(
				[
					confirmingProducts.length
						? ctx.query({
								products: {
									where: { id: { in: confirmingProducts } },
									fields: ['active'],
									limit: confirmingProducts.length
								}
							})
						: Effect.succeed({ products: { rows: [] } }),
					config?.floor_rule === 'refuse'
						? scopedFloors(
								ctx,
								confirming.flatMap((order) => {
									const group = order.warehouse
										? byWarehouse.get(order.warehouse)?.group_code
										: undefined;
									return order.direction === 'sales' && group
										? [
												{
													currency: order.currency,
													group_code: group,
													on: order.ordered_on,
													products: (byOrder.get(order.id) ?? []).map((line) => line.product)
												}
											]
										: [];
								})
							)
						: Effect.succeed([])
				],
				{ concurrency: 'unbounded' }
			);
			const activeProducts = new Set(
				products.rows.filter((row) => row.active).map((row) => row.id)
			);
			const transformed = [];
			for (const { before: old, set: input, after } of changes) {
				if (
					input.kingdee !== undefined ||
					input.party_name !== undefined ||
					input.commission !== undefined ||
					input.freight_treatment !== undefined
				)
					return yield* ctx.refuse('errors.evidence_sealed');
				if (
					input.source_order_key !== undefined &&
					input.source_order_key !== old.source_order_key &&
					(ctx.actor.kind !== 'system' || old.linked)
				)
					return yield* ctx.refuse('errors.evidence_sealed');
				if (old.linked && input.linked === false)
					return yield* ctx.refuse('errors.evidence_sealed');
				if (input.print_values && !validPrintValues(input.print_values))
					return yield* ctx.refuse('errors.print_values_invalid', { field: 'print_values' });
				if (input.direction !== undefined && input.direction !== old.direction)
					return yield* ctx.refuse('errors.line_basis_locked', { field: 'direction' });
				if (input.payment_terms === null)
					return yield* ctx.refuse('errors.payment_terms_required', { field: 'payment_terms' });
				if (
					input.logistics_handler &&
					!logisticsStaff(handlers.rows, teams.rows, input.logistics_handler)
				)
					return yield* ctx.refuse('errors.logistics_handler', { field: 'logistics_handler' });
				const metadata = metadataOnly(input);
				if (old.archived && Object.keys(input).some((key) => key !== 'archived'))
					return yield* ctx.refuse('errors.order_archived');
				if (input.archived === true && !metadata) return yield* ctx.refuse('errors.order_archived');
				if (metadata) {
					transformed.push(input);
					continue;
				}
				// Active linked orders accept header edits (Kingdee auto-versions them); void/closed Kingdee orders stay locked.
				const changedHeader = kingdeeHeader.find(
					(k) => old.linked && input[k] !== undefined && input[k] !== old[k]
				);
				if (changedHeader && kingdeeEnded(old))
					return yield* ctx.refuse('errors.kingdee_ended', { field: changedHeader });
				if (old.linked && old.write_target) {
					if (input.owner !== undefined && input.owner !== old.owner) {
						const profile = byOwner.get(after.owner);
						if (!(profile?.kingdee_employee_id && profile.kingdee_department_id))
							return yield* ctx.refuse('errors.kingdee_owner_unbound', { field: 'owner' });
					}
					if (
						(input.currency !== undefined && input.currency !== old.currency) ||
						(input.payment_terms !== undefined && input.payment_terms !== old.payment_terms)
					) {
						const setup = byLedger.get(old.ledger);
						const mapping =
							setup && !(setup.kind === 'incomplete' && setup.field === 'writeAccount')
								? orderMapping(
										setup,
										old.direction,
										after.currency,
										after.payment_terms ? (termsById.get(after.payment_terms) ?? '') : '',
										old.kingdee?.status === 'issued'
									)
								: null;
						if (mapping?.kind === 'incomplete')
							return yield* ctx.refuse(orderSetupMessage(mapping.field));
					}
				}
				// Kingdee takes a customer's order number until the order ends
				if (after.customer_po_no !== old.customer_po_no && kingdeeEnded(old))
					return yield* ctx.refuse('errors.kingdee_ended', { field: 'customer_po_no' });
				// the delivery date is Kingdee's lines' own
				if (old.linked && deliveryOn(after.trade) !== deliveryOn(old.trade) && kingdeeEnded(old))
					return yield* ctx.refuse('errors.kingdee_ended', { field: 'trade' });
				const party = parties.rows.find((p) => p.id === after.party);
				const warehouse = after.warehouse ? byWarehouse.get(after.warehouse) : undefined;
				const admitted = yield* admitParty(ctx, party, old.direction, warehouse);
				if (old.linked && admitted.source !== old.ledger)
					return yield* ctx.refuse('errors.ledger_mismatch', { field: 'party' });
				if (
					after.buyer_contact &&
					!contacts.rows.some((c) => c.id === after.buyer_contact && c.party === after.party)
				)
					return yield* ctx.refuse('errors.contact_party', { field: 'buyer_contact' });
				const own = byOrder.get(old.id) ?? [];
				const movedParty = after.party !== old.party;
				const movedWarehouse = after.warehouse !== old.warehouse;
				const movedTerms = after.payment_terms !== old.payment_terms;
				const movedTradeKind = old.trade.kind !== after.trade.kind;
				const beforeWarehousePlace = warehousePlace(
					old.warehouse ? byWarehouse.get(old.warehouse) : undefined
				);
				const afterWarehousePlace = warehousePlace(warehouse);
				const beforeDeliveryDefault = defaultDeliveryAddress(old.direction, {
					warehouse: beforeWarehousePlace,
					partyAddress: parties.rows.find((p) => p.id === old.party)?.address,
					selfPickup: isSelfPickupTerms(
						old.payment_terms ? settlementNameById.get(old.payment_terms) : null
					)
				});
				const afterDeliveryDefault = defaultDeliveryAddress(old.direction, {
					warehouse: afterWarehousePlace,
					partyAddress: admitted.address,
					selfPickup: isSelfPickupTerms(
						after.payment_terms ? settlementNameById.get(after.payment_terms) : null
					)
				});
				const defaults = {
					...defaultPlaces(
						old.direction,
						after.trade,
						after.delivery_address,
						input,
						{
							warehouse: beforeWarehousePlace,
							deliveryAddress: beforeDeliveryDefault
						},
						{
							...(movedWarehouse || movedTradeKind ? { warehouse: afterWarehousePlace } : {}),
							...(movedParty || movedWarehouse || movedTerms || movedTradeKind
								? { deliveryAddress: afterDeliveryDefault }
								: {})
						}
					),
					// a new party brings its own contact unless the writer names one
					...(movedParty && input.buyer_contact === undefined
						? { buyer_contact: buyerOf(contacts.rows, after.party) }
						: {})
				};
				// a changed pricing basis re-prices every line through this order's layer (each line's own transform)
				const repriced =
					own.length && pricingBasis.some((k) => input[k] !== undefined && input[k] !== old[k])
						? {
								lines: {
									...input.lines,
									update: [
										...(input.lines?.update ?? []),
										...own
											.filter((l) => !input.lines?.update?.some((u) => u.target.id === l.id))
											.map((l) => ({
												target: { id: l.id, revision: l.revision },
												set: { quantity: l.quantity }
											}))
									]
								}
							}
						: {};
				const common = {
					...input,
					...defaults,
					...repriced,
					// A changed owner needs a fresh match from Kingdee before commission is payable.
					...(old.kingdee && old.owner !== after.owner
						? { kingdee: { ...old.kingdee, owner_verified: false } }
						: {}),
					ledger: admitted.source,
					...(movedParty ? { party_name: admitted.name } : {}),
					...(input.print_values ? { print_values: orderedPrintValues(input.print_values) } : {})
				};
				if (old.linked || !after.linked) {
					transformed.push(common);
					continue;
				}
				// unlinked -> linked: the saved order goes to Kingdee as it stands
				if (terms.some((k) => input[k] !== undefined && input[k] !== old[k]))
					return yield* ctx.refuse('errors.save_before_confirm');
				if (!config) return yield* ctx.refuse('errors.configuration_missing');
				if (!own.length) return yield* ctx.refuse('errors.lines_required');
				// a line a commercial manager has yet to decide waits, rather than reaching Kingdee
				if (own.some((l) => l.$approval)) return yield* ctx.refuse('errors.lines_pending');
				if (old.warehouse && !warehouse?.active)
					return yield* ctx.refuse('errors.warehouse_inactive');
				if (!old.payment_terms)
					return yield* ctx.refuse('errors.payment_terms', { field: 'payment_terms' });
				if (own.some((l) => !activeProducts.has(l.product)))
					return yield* ctx.refuse('errors.product_inactive');
				// a floor that moved since the line was priced still holds
				if (
					config.floor_rule === 'refuse' &&
					old.direction === 'sales' &&
					own.some((l) => {
						const floor = floorFor(old, warehouse?.group_code, l, floors);
						const floorNet = floor ? floorNetInUnit(floor, l.unit) : null;
						return (
							!floor ||
							floorNet === null ||
							quoteBelowFloor({ ...l, floor_net: floorNet }, old.tax_inclusive)
						);
					})
				)
					return yield* ctx.refuse('errors.floor_below');
				const setup = byLedger.get(old.ledger);
				// Local confirmation stays local for a read-only workspace. A configured writer must be complete.
				const mapping =
					setup && !(setup.kind === 'incomplete' && setup.field === 'writeAccount')
						? orderMapping(
								setup,
								old.direction,
								old.currency,
								termsById.get(old.payment_terms) ?? ''
							)
						: null;
				if (mapping?.kind === 'incomplete')
					return yield* ctx.refuse(orderSetupMessage(mapping.field));
				const write_target = mapping?.target ?? null;
				// Kingdee names every order's salesperson and department
				const profile = byOwner.get(old.owner);
				if (write_target && !(profile?.kingdee_employee_id && profile.kingdee_department_id))
					return yield* ctx.refuse('errors.kingdee_owner_unbound');
				transformed.push({
					...common,
					source_order_key: old.source_order_key ?? crypto.randomUUID(),
					party_name: admitted.name,
					freight_treatment: config.freight_treatment,
					write_target,
					commission: commissionRule(rules.rows, old.currency, old.ordered_on)
				});
			}
			return transformed;
		}
	},
	// an own draft's delete is judged by its holders' policies; its lines go with it
	delete: {}
});
