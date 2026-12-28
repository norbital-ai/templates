import {
	defaultDeliveryAddress,
	isSelfPickupTerms,
	orderTrade,
	warehousePlace
} from '../../../lib/order-trade.js';
import { kingdeeEnded } from '../../../lib/order-state.js';
import {
	logisticsTeams,
	logisticsStaff,
	brandHandlers,
	logisticsAssignments,
	logisticsDocument,
	logisticsLine,
	logisticsOrder,
	logisticsOrderGroup,
	logisticsParty
} from '../../../lib/logistics.js';
import { lineFact, lineFacts, moved, orderTitle } from '../../../lib/order-notices.js';
import {
	OrderNoticeService,
	withOrderNotices,
	type DirectOrderEvent
} from '../../../lib/services/order-notices.js';
import { reservedGone } from '../../../lib/reservation.js';
import { regionKeyOf } from '../../../lib/quantities.js';
import { overSellingLimit, sellingLimitsRead, type Selling } from '../../../lib/selling-limit.js';
import {
	orderMapping,
	orderSetup,
	orderSetupMessage
} from '../../../integration/kingdee/configuration.js';
import {
	model,
	type EffectCtx,
	type Id,
	type Row,
	type StoredRow,
	type WriteCtx
} from '@norbital-ai/fuselage';
import { Effect } from 'effect';
import {
	floorFor,
	floorNetInUnit,
	quoteBelowFloor,
	scopedFloors
} from '../../../lib/commercial.js';
const terms = [
	'direction',
	'party',
	'owner',
	'warehouse',
	'ordered_on',
	'estimated_delivery_date',
	'currency',
	'tax_inclusive',
	'payment_terms',
	'trade',
	'contact',
	'party_order_no',
	'delivery_address',
	'logistics_handler',
	'contract_remarks'
] as const;
const noStaff = { sys_user: { rows: [] }, sys_team: { rows: [] } } as const;
/** The handlers a write names and the teams holding `logistics`: read only when it names one. */
const staffOf = (ctx: WriteCtx<'orders'>, handlers: readonly Id<'sys_user'>[]) =>
	handlers.length
		? Effect.all(
				{
					sys_user: ctx.query.sys_user({
						name: 'default',
						where: { id: { in: [...new Set(handlers)] } },
						limit: handlers.length
					}),
					sys_team: ctx.query.sys_team(logisticsTeams)
				},
				{ concurrency: 'unbounded' }
			)
		: Effect.succeed(noStaff);
/** A remark or archive change: it touches no commercial term, line or status. */
const metadataOnly = (set: object) =>
	Object.keys(set).every((key) => ['contract_remarks', 'archived'].includes(key));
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
/** The contact an order names: one of its party's, by default the party's Kingdee contact. */
const contactOf = (contacts: readonly Contact[], party: Id<'parties'>) =>
	contacts.find((c) => c.party === party && c.primary)?.id ?? null;
/** The contacts a batch of orders can name: each party's Kingdee contact and each contact set. */
const contactsRead = (parties: readonly Id<'parties'>[], named: readonly Id<'contacts'>[]) =>
	({
		name: 'row',
		where: {
			or: [{ party: { in: [...parties] }, primary: { eq: true } }, { id: { in: [...named] } }]
		},
		// a party Kingdee keeps as customer and supplier has a contact from each
		limit: Math.max(1, 2 * parties.length + named.length)
	}) as const;

/** What an edit did to an order's own fields, a line each; `null` where none of them changed. */
const headerFacts = Effect.fnUntraced(function* (
	ctx: Pick<EffectCtx<'orders'>, 'query' | 'actor'>,
	changes: readonly { readonly before: Row<'orders'>; readonly after: Row<'orders'> }[]
) {
	const isSync = ctx.actor.kind === 'system';
	const edits = changes.map(({ before, after }) =>
		terms.filter(
			(key) =>
				JSON.stringify(before[key]) !== JSON.stringify(after[key]) &&
				// what a read fills in for the first time is no edit
				!(isSync && before[key] === null)
		)
	);
	const named = <
		K extends 'warehouse' | 'owner' | 'logistics_handler' | 'payment_terms' | 'contact'
	>(
		key: K
	) => [
		...new Set(
			changes.flatMap(({ before, after }, i) =>
				edits[i]?.includes(key) ? [before[key] ?? [], after[key] ?? []].flat() : []
			)
		)
	];
	const [warehouses, members, settled, contacts] = [
		named('warehouse'),
		[...named('owner'), ...named('logistics_handler')],
		named('payment_terms'),
		named('contact')
	];
	const read = yield* Effect.all(
		{
			warehouses: ctx.query.warehouses({
				name: 'row',
				where: { id: { in: warehouses } },
				limit: Math.max(1, warehouses.length)
			}),
			sys_user: ctx.query.sys_user({
				name: 'default',
				where: { id: { in: members } },
				limit: Math.max(1, members.length)
			}),
			settlements: ctx.query.settlements({
				name: 'default',
				where: { id: { in: settled } },
				limit: Math.max(1, settled.length)
			}),
			contacts: ctx.query.contacts({
				name: 'row',
				where: { id: { in: contacts } },
				limit: Math.max(1, contacts.length)
			})
		},
		{ concurrency: 'unbounded' }
	);
	const names = new Map<string, string | null>(
		[
			...read.warehouses.rows,
			...read.sys_user.rows,
			...read.settlements.rows,
			...read.contacts.rows
		].map(({ id, name }) => [id, name])
	);
	return changes.map(({ before, after }, i) => {
		const keys = edits[i] ?? [];
		if (keys.length === 0) return null;
		return keys.flatMap((key) => {
			switch (key) {
				case 'party':
					return [moved(before.party_name, after.party_name)];
				case 'owner':
					return [
						moved(
							names.get(before.owner) ?? before.owner_name,
							names.get(after.owner) ?? after.owner_name
						)
					];
				case 'warehouse':
				case 'logistics_handler':
				case 'payment_terms':
				case 'contact':
					return [
						moved(
							names.get(before[key] ?? '') ?? before[key],
							names.get(after[key] ?? '') ?? after[key]
						)
					];
				case 'ordered_on':
				case 'estimated_delivery_date':
				case 'currency':
				case 'party_order_no':
				case 'delivery_address':
				case 'contract_remarks':
					return [moved(before[key], after[key])];
				case 'direction':
				case 'tax_inclusive':
				case 'trade':
					return [];
			}
		});
	});
});

/** The carried write that lets go of what these lines reserve. */
const released = (lines: readonly Pick<StoredRow<'order_lines'>, 'id' | 'revision'>[]) => ({
	order_lines: {
		update: lines.map(({ id, revision }) => ({
			target: { id, revision },
			set: { reserved: '0.000' }
		}))
	}
});

export default model('orders', {
	description: 'models.orders.description',
	record_label: 'record.number',
	fields: {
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
		/** Archived here or voided in Kingdee: never a sale or a purchase. */
		voided: {
			kind: 'bool',
			computed: 'archived || coalesce(json_text(kingdee, "status"), "") == "void"'
		},
		/** Saved in Kingdee and not audited there: it wants goods, and no DO can ship it yet. */
		unaudited: {
			kind: 'bool',
			computed: 'coalesce(json_text(kingdee, "status"), "") == "draft"'
		},
		ordered_on: {
			kind: 'date',
			default: { var: 'today' }
		},
		estimated_delivery_date: {
			kind: 'date',
			optional: true
		},
		currency: {
			kind: 'currency'
		},
		tax_inclusive: {
			kind: 'bool',
			default: false
		},
		// Kingdee's settlement method (结算方式), written to the SO or PO
		payment_terms: {
			kind: 'ref',
			to: 'settlements',
			optional: true,
			where: { active: { eq: true } }
		},
		trade: { kind: 'json', shape: orderTrade, default: { kind: 'domestic' } },
		// one of the party's contacts: its name, phone and email print on the documents
		contact: { kind: 'ref', to: 'contacts', optional: true, was: 'buyer_contact' },
		// the party's own number for this order: Kingdee's 客户订单号 on an SO, its 供应商订单编号 on a PO, 100 characters of it
		party_order_no: { kind: 'text', optional: true, max: 100, was: 'customer_po_no' },
		delivery_address: { kind: 'text', optional: true },
		// the seller's own logistics staff; it prints in the contract's signature block
		logistics_handler: {
			kind: 'ref',
			to: 'sys_user',
			optional: true,
			where: { active: { eq: true } }
		},
		// printed at the bottom of contracts above the signing block
		contract_remarks: {
			kind: 'text',
			optional: true
		},
		party_name: {
			kind: 'text',
			optional: true
		},
		owner_name: {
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
					owner_verified: { kind: 'bool', optional: true },
					exchange_rate: { kind: 'text' }
				}
			}
		},
		// the Kingdee SO's FInterID, filterable: a sync reads only the orders a Kingdee window names
		kingdee_fid: { kind: 'text', computed: 'json_text(kingdee, "fid")' }
	},
	// an order's owner shows by name in the order's own read: whoever reads an order reads its owner's name
	queries: {
		default: {
			fields: 'all',
			owner: { fields: ['name'] },
			party: { fields: 'all' },
			ledger: { fields: ['name', 'state', 'status'] },
			payment_terms: { fields: ['code', 'name', 'active'] },
			contact: { fields: ['name', 'phone', 'email'] },
			warehouse: { fields: ['name', 'address', 'group_code'] },
			groups: { fields: 'all' },
			// documents print each product's code, brand, origin and line packaging
			lines: {
				fields: 'all',
				group: { fields: ['sequence', 'estimated_delivery_date'] },
				product: {
					fields: ['source_number', 'brand', 'brand_en', 'producing_area'],
					brand: { fields: ['name'] }
				},
				packaging: { fields: ['name'] }
			},
			transactions: { fields: 'all' },
			amendments: { fields: ['version'] }
		},
		row: { fields: 'all' },
		// the lines of a period's orders, as the purchase report lists them
		report: {
			fields: [
				'number',
				'direction',
				'linked',
				'voided',
				'ledger',
				'ordered_on',
				'currency',
				'party',
				'owner_name',
				'contract_remarks'
			],
			party: { fields: ['name', 'related_party'] },
			payment_terms: { fields: ['name'] },
			lines: {
				fields: [
					'product',
					'product_name',
					'product_spec',
					'unit',
					'quantity',
					'shipped_quantity',
					'net',
					'tax',
					'total'
				]
			},
			transactions: {
				fields: ['kind', 'reference', 'status', 'issued_on', 'due_on', 'total', 'items']
			}
		},
		// the sales commission is counted on
		commission: {
			fields: [
				'number',
				'direction',
				'linked',
				'owner',
				'warehouse',
				'currency',
				'ordered_on',
				'kingdee'
			],
			party: { fields: ['external_code'] },
			lines: {
				fields: ['product', 'product_code', 'product_name', 'unit', 'quantity', 'net', 'floor_net']
			}
		},
		// what an order's quotation or contract prints
		document: {
			fields: [
				'number',
				'direction',
				'party',
				'warehouse',
				'currency',
				'ordered_on',
				'estimated_delivery_date',
				'tax_inclusive',
				'trade',
				'party_order_no',
				'delivery_address',
				'contract_remarks',
				'owner',
				'logistics_handler'
			],
			party: { fields: ['name', 'external_code', 'source_number', 'address', 'phone'] },
			payment_terms: { fields: ['name'] },
			contact: { fields: ['name', 'phone', 'email'] },
			lines: {
				fields: 'all',
				product: {
					fields: ['source_number', 'brand', 'brand_en', 'producing_area'],
					brand: { fields: ['name'] }
				},
				packaging: { fields: ['name'] }
			},
			groups: { fields: ['estimated_delivery_date'] }
		},
		// the signed orders whose terms may ask for money before the goods
		prepayment: {
			fields: [
				'direction',
				'linked',
				'active',
				'unaudited',
				'payment_terms',
				'ordered_on',
				'currency',
				'total',
				'owner',
				'estimated_delivery_date'
			],
			party: { fields: ['related_party'] },
			payment_terms: { fields: ['name'] },
			lines: {
				fields: ['quantity', 'shipped_quantity', 'open_qty', 'total'],
				group: { fields: ['estimated_delivery_date'] }
			}
		},
		// what an order comes to in all
		in_all: { fields: ['total', 'currency', 'line_count'] },
		// the lines of some Kingdee orders by their numbers there, how each amount splits into net and tax, and whose they are
		kingdee_lines: {
			fields: ['direction', 'ledger', 'kingdee_fid', 'owner_name'],
			lines: { fields: ['source_entry_id', 'product_name', 'unit', 'net', 'tax'] }
		},
		// an order as the sync compares it with Kingdee and sends it
		kingdee: {
			fields: [
				'number',
				'direction',
				'ledger',
				'linked',
				'write_target',
				'source_order_key',
				'kingdee',
				'kingdee_fid',
				'owner',
				'logistics_handler',
				'currency',
				'tax_inclusive',
				'trade',
				'ordered_on',
				'estimated_delivery_date',
				'party_order_no',
				'line_count',
				'updated_at'
			],
			party: { fields: ['external_code'] },
			payment_terms: { fields: ['code'] },
			// joined for a read to ask which orders lack a batch, a line or a line's entry; no read answers them
			groups: { fields: ['sequence'] },
			lines: { fields: ['source_entry_id', 'shipped_quantity', 'group'] }
		},
		// which orders hold none of Kingdee's amendments yet: the amendment read asks for those alone
		unamended: {
			fields: ['ledger', 'direction', 'kingdee_fid', 'kingdee'],
			amendments: { fields: ['version'] }
		},
		// whether Kingdee can take an order, and how it is paid
		terms: {
			fields: [
				'number',
				'direction',
				'linked',
				'archived',
				'owner',
				'currency',
				'kingdee',
				'ledger',
				'payment_terms'
			],
			ledger: { fields: ['name', 'state', 'status'] },
			payment_terms: { fields: ['code', 'name', 'active'] }
		},
		// an order as a notice tells of it
		told: {
			fields: ['number', 'direction', 'party_name', 'owner', 'owner_name', 'logistics_handler'],
			lines: {
				fields: ['product_name', 'quantity', 'unit'],
				group: { fields: ['estimated_delivery_date'] }
			}
		},
		// the orders as their sheet lists them
		sheet: {
			fields: [
				'number',
				'direction',
				'party',
				'owner',
				'warehouse',
				'ordered_on',
				'estimated_delivery_date',
				'currency',
				'tax_inclusive',
				'trade',
				'party_order_no',
				'delivery_address',
				'logistics_handler',
				'contract_remarks'
			],
			payment_terms: { fields: ['code'] },
			contact: { fields: ['name'] }
		},
		logistics: {
			fields: logisticsOrder,
			owner: { fields: ['name'] },
			party: { fields: logisticsParty },
			groups: { fields: logisticsOrderGroup },
			lines: {
				fields: logisticsLine,
				group: { fields: ['sequence', 'estimated_delivery_date'] },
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
			'party_name',
			'owner_name'
		],
		groups: {
			fields: ['sequence', 'estimated_delivery_date']
		},
		lines: {
			fields: [
				'group',
				'batch_sequence',
				'product',
				'quantity',
				'unit_price',
				'discount_pct',
				'tax_rate',
				'packaging',
				'purchase_order_no',
				'reserved',
				'line_key',
				'source_entry_id'
			]
		},
		filled: { fields: ['ledger'], lines: { fields: ['unit_price', 'tax_rate'] } },
		transform: function* (changes, ctx) {
			if (ctx.approving) {
				// what the order's lines reserve must still fit in Kingdee's stock and Available in their regions
				yield* reservedGone(ctx, { orders: changes.map(({ after }) => after.id) });
				return changes.map(({ set }) => set);
			}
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
						set.party_name ||
						set.owner_name
				)
			)
				return yield* ctx.refuse('errors.save_before_confirm');
			const rows = changes.map(({ after }) => after);
			// a create can arrive without its party: it is refused below, not read with an empty id
			const partyIds = [...new Set(rows.flatMap((r) => (r.party ? [r.party] : [])))];
			const warehouseIds = [...new Set(rows.flatMap((r) => r.warehouse ?? []))];
			const settlementIds = [...new Set(rows.flatMap((r) => r.payment_terms ?? []))];
			const ownerIds = [...new Set(rows.flatMap((r) => (r.owner ? [r.owner] : [])))];
			const lineProductIds = [
				...new Set(
					changes.flatMap(({ after, set }) =>
						!after.logistics_handler && set.lines?.length ? set.lines.map((l) => l.product) : []
					)
				)
			];
			const [
				{ parties, warehouses, contacts, settlements, sys_user: ownerUsers },
				autoLookup,
				{ sys_user: handlers, sys_team: teams }
			] = yield* Effect.all(
				[
					Effect.all(
						{
							parties: ctx.query.parties({
								name: 'default',
								where: { id: { in: partyIds } },
								limit: Math.max(1, partyIds.length)
							}),
							warehouses: ctx.query.warehouses({
								name: 'row',
								where: { id: { in: warehouseIds } },
								limit: Math.max(1, warehouseIds.length)
							}),
							contacts: ctx.query.contacts(
								contactsRead(
									partyIds,
									rows.flatMap((r) => r.contact ?? [])
								)
							),
							settlements: ctx.query.settlements({
								name: 'default',
								where: { id: { in: settlementIds } },
								limit: Math.max(1, settlementIds.length)
							}),
							sys_user: ctx.query.sys_user({
								name: 'default',
								where: { id: { in: ownerIds } },
								limit: Math.max(1, ownerIds.length)
							})
						},
						{ concurrency: 'unbounded' }
					),
					lineProductIds.length
						? Effect.all(
								{
									products: ctx.query.products({
										name: 'row',
										where: { id: { in: lineProductIds } },
										limit: lineProductIds.length
									}),
									brand_assignments: ctx.query.brand_assignments(logisticsAssignments)
								},
								{ concurrency: 'unbounded' }
							)
						: Effect.succeed({ products: { rows: [] }, brand_assignments: { rows: [] } }),
					staffOf(
						ctx,
						rows.flatMap((r) => r.logistics_handler ?? [])
					)
				],
				{ concurrency: 'unbounded' }
			);
			const settlementNameById = new Map(settlements.rows.map((s) => [s.id, s.name]));
			const ownerNameById = new Map(ownerUsers.rows.map((u) => [u.id, u.name]));
			const brandOf = new Map(autoLookup.products.rows.map(({ id, brand }) => [id, brand]));
			const out = [];
			for (const { after: row, set } of changes) {
				// Kingdee takes no order without its settlement method, so an order starts with one
				if (!row.payment_terms)
					return yield* ctx.refuse('errors.payment_terms_required', { field: 'payment_terms' });
				if (
					row.logistics_handler &&
					!logisticsStaff(handlers.rows, teams.rows, row.logistics_handler)
				)
					return yield* ctx.refuse('errors.logistics_handler', { field: 'logistics_handler' });
				// an order that names nobody takes the one person in logistics who handles most of its brands
				const matched = row.logistics_handler
					? null
					: brandHandlers(
							(set.lines ?? []).map(({ product }) => brandOf.get(product) ?? null),
							autoLookup.brand_assignments.rows
						).lead;
				const warehouse = warehouses.rows.find((w) => w.id === row.warehouse);
				const party = yield* admitParty(
					ctx,
					parties.rows.find((p) => p.id === row.party),
					row.direction,
					warehouse
				);
				if (
					row.contact &&
					!contacts.rows.some((c) => c.id === row.contact && c.party === row.party)
				)
					return yield* ctx.refuse('errors.contact_party', { field: 'contact' });
				const deliveryDefault = defaultDeliveryAddress(row.direction, {
					warehouse: warehousePlace(warehouse),
					partyAddress: party.address,
					selfPickup: isSelfPickupTerms(settlementNameById.get(row.payment_terms))
				});
				out.push({
					...set,
					...(matched ? { logistics_handler: matched } : {}),
					...(set.delivery_address === undefined && deliveryDefault !== null
						? { delivery_address: deliveryDefault }
						: {}),
					...(set.contact === undefined ? { contact: contactOf(contacts.rows, row.party) } : {}),
					source_order_key: row.source_order_key ?? crypto.randomUUID(),
					ledger: party.source,
					party_name: party.name,
					owner_name: row.owner ? (ownerNameById.get(row.owner) ?? null) : null
				});
			}
			return out;
		},
		effect: function* (changes, ctx) {
			// an order Kingdee's read brings in is told with its lines, which come after it
			if (ctx.actor.kind === 'system' && 'sync' in ctx.actor.by) return;
			yield* withOrderNotices(
				ctx,
				Effect.gen(function* () {
					const notices = yield* OrderNoticeService;
					yield* notices.notifyOrders(
						changes.map(({ after }) => ({
							action: 'created' as const,
							order: after.id,
							recordIds: [after.id],
							at: after.created_at,
							dedupe: `created:${after.id}:${after.revision}`
						}))
					);
				})
			);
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
			'owner_name'
		],
		groups: {
			fields: ['sequence', 'estimated_delivery_date']
		},
		lines: {
			fields: [
				'group',
				'batch_sequence',
				'product',
				'quantity',
				'unit_price',
				'discount_pct',
				'tax_rate',
				'packaging',
				'purchase_order_no',
				'reserved'
			]
		},
		transform: function* (changes, ctx) {
			if (ctx.approving) {
				// what the order's lines reserve must still fit in Kingdee's stock and Available in their regions
				yield* reservedGone(ctx, { orders: changes.map(({ after }) => after.id) });
				return changes.map(({ set }) => set);
			}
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
			// a remark or archive change reads no party or warehouse; an archived order lets go of what its lines reserve,
			// and one taken back sells again
			const priced = changes.filter(({ set }) => !metadataOnly(set));
			const ids = [
				...new Set([
					...priced.map((c) => c.before.id),
					...changes.filter(({ set }) => set.archived !== undefined).map((c) => c.before.id)
				])
			];
			const movedOwnerIds = [
				...new Set(
					priced.flatMap(({ before, after }) => (after.owner !== before.owner ? [after.owner] : []))
				)
			];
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
					priced.flatMap(({ before, after }) => [before, after].flatMap((o) => o.warehouse ?? []))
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
				...new Set(
					[
						...priced.flatMap(({ before, after }) => [before, after]),
						...confirming,
						...amending
					].flatMap((order) => order.payment_terms ?? [])
				)
			];
			const ledgerIds = [...new Set([...confirming, ...amending].map((order) => order.ledger))];
			// whom Kingdee will name: the salesperson, and whoever has the logistics
			const namedIds = [
				...new Set([
					...[...confirming, ...amending].map((order) => order.owner),
					...confirming.flatMap((order) => order.logistics_handler ?? []),
					...changes.flatMap(({ before, set }) =>
						before.linked && before.write_target ? (set.logistics_handler ?? []) : []
					)
				])
			];
			const [
				{
					parties,
					order_lines: lines,
					order_groups: orderGroups,
					commercial_settings: settings,
					selling_limits: limits,
					warehouses,
					contacts,
					sys_integration: ledgers,
					settlements,
					user_profiles: profiles,
					sys_user: movedOwners
				},
				{ sys_user: handlers, sys_team: teams }
			] = yield* Effect.all(
				[
					Effect.all(
						{
							parties: ctx.query.parties({
								name: 'default',
								where: { id: { in: partyIds } },
								limit: Math.max(1, partyIds.length)
							}),
							order_lines: ctx.query.order_lines({
								name: 'row',
								where: { order: { in: ids } }
							}),
							order_groups: ctx.query.order_groups({
								name: 'row',
								where: { order: { in: ids } },
								limit: 10_000
							}),
							commercial_settings: ctx.query.commercial_settings({
								name: 'default',
								where: { code: { eq: 'default' } },
								limit: 1
							}),
							selling_limits: ctx.query.selling_limits(sellingLimitsRead),
							warehouses: ctx.query.warehouses({
								name: 'row',
								where: { id: { in: warehouseIds } },
								limit: Math.max(1, warehouseIds.length)
							}),
							contacts: ctx.query.contacts(
								contactsRead(
									partyIds,
									priced.flatMap(({ after }) => after.contact ?? [])
								)
							),
							settlements: ctx.query.settlements({
								name: 'default',
								where: { id: { in: settlementIds } },
								limit: Math.max(1, settlementIds.length)
							}),
							sys_integration: ctx.query.sys_integration({
								name: 'default',
								where: { id: { in: ledgerIds }, integration: { eq: 'kingdee' } },
								limit: Math.max(1, ledgerIds.length)
							}),
							user_profiles: ctx.query.user_profiles({
								name: 'row',
								where: { user_id: { in: namedIds } },
								limit: Math.max(1, namedIds.length)
							}),
							sys_user: ctx.query.sys_user({
								name: 'default',
								where: { id: { in: movedOwnerIds } },
								limit: Math.max(1, movedOwnerIds.length)
							})
						},
						{ concurrency: 'unbounded' }
					),
					staffOf(
						ctx,
						changes.flatMap(({ set }) => set.logistics_handler ?? [])
					)
				],
				{ concurrency: 'unbounded' }
			);
			const movedOwnerNameById = new Map(movedOwners.rows.map((u) => [u.id, u.name]));
			const groupsOf = Map.groupBy(orderGroups.rows, (group) => group.order);
			const config = settings.rows[0];
			// what a confirmation checks: each line's product still active and, under `refuse`, at or above its floor
			const byOrder = Map.groupBy(lines.rows, (line) => line.order);
			const confirmingLines = confirming.flatMap((order) => byOrder.get(order.id) ?? []);
			const byWarehouse = new Map(warehouses.rows.map((row) => [row.id, row]));
			const profileOf = new Map(profiles.rows.map((row) => [row.user_id, row]));
			const termsById = new Map(
				settlements.rows.filter((row) => row.active).map((row) => [row.id, row.code])
			);
			const settlementNameById = new Map(settlements.rows.map((row) => [row.id, row.name]));
			const byLedger = new Map(ledgers.rows.map((row) => [row.id, orderSetup(row.configuration)]));
			const confirmingProducts = [...new Set(confirmingLines.map((line) => line.product))];
			const [products, floors] = yield* Effect.all(
				[
					confirmingProducts.length
						? ctx.query.products({
								name: 'row',
								where: { id: { in: confirmingProducts } },
								limit: confirmingProducts.length
							})
						: Effect.succeed({ rows: [] }),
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
			// lines whose reservation ends with this save: their order is archived
			const letGo: (typeof lines.rows)[number][] = [];
			for (const [rowIndex, { before: old, set: input, after }] of changes.entries()) {
				if (
					input.kingdee !== undefined ||
					input.party_name !== undefined ||
					input.owner_name !== undefined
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
					if (input.archived === true) letGo.push(...(byOrder.get(old.id) ?? []));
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
						const profile = profileOf.get(after.owner);
						if (!(profile?.kingdee_employee_id && profile.kingdee_department_id))
							return yield* ctx.refuse('errors.kingdee_owner_unbound', { field: 'owner' });
					}
					if (
						input.logistics_handler &&
						input.logistics_handler !== old.logistics_handler &&
						!kingdeeEnded(old) &&
						!profileOf.get(input.logistics_handler)?.kingdee_biller_id
					)
						return yield* ctx.refuse('errors.kingdee_logistics_unbound', {
							field: 'logistics_handler'
						});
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
				// Kingdee takes the party's order number until the order ends
				if (after.party_order_no !== old.party_order_no && kingdeeEnded(old))
					return yield* ctx.refuse('errors.kingdee_ended', { field: 'party_order_no' });
				// the delivery date is Kingdee's lines' own
				const due = after.estimated_delivery_date;
				const movedDue = due !== old.estimated_delivery_date;
				if (old.linked && movedDue && kingdeeEnded(old))
					return yield* ctx.refuse('errors.kingdee_ended', { field: 'estimated_delivery_date' });
				const party = parties.rows.find((p) => p.id === after.party);
				const warehouse = after.warehouse ? byWarehouse.get(after.warehouse) : undefined;
				const admitted = yield* admitParty(ctx, party, old.direction, warehouse);
				if (old.linked && admitted.source !== old.ledger)
					return yield* ctx.refuse('errors.ledger_mismatch', { field: 'party' });
				if (
					after.contact &&
					!contacts.rows.some((c) => c.id === after.contact && c.party === after.party)
				)
					return yield* ctx.refuse('errors.contact_party', { field: 'contact' });
				const own = byOrder.get(old.id) ?? [];
				// a batch goes only with nothing left in it: this save may move or drop its lines first
				const leaving = new Set([
					...(input.lines?.delete ?? []).map((line) => line.id),
					...(input.lines?.update ?? []).flatMap(({ target, set }) =>
						set.group !== undefined || set.batch_sequence != null ? [target.id] : []
					)
				]);
				const dropped = new Set((input.groups?.delete ?? []).map((group) => group.id));
				if (own.some((line) => line.group && dropped.has(line.group) && !leaving.has(line.id)))
					return yield* ctx.refuse('errors.group_has_lines', { row: rowIndex });
				const movedWarehouse = after.warehouse !== old.warehouse;
				// an order that ships from another region lets go of what its lines reserve
				const regionOf = (id: typeof old.warehouse) => regionKeyOf(id ? byWarehouse.get(id) : null);
				const movedRegion = movedWarehouse && regionOf(after.warehouse) !== regionOf(old.warehouse);
				const movedParty = after.party !== old.party;
				const movedTerms = after.payment_terms !== old.payment_terms;
				const beforeDeliveryDefault = defaultDeliveryAddress(old.direction, {
					warehouse: warehousePlace(old.warehouse ? byWarehouse.get(old.warehouse) : undefined),
					partyAddress: parties.rows.find((p) => p.id === old.party)?.address,
					selfPickup: isSelfPickupTerms(
						old.payment_terms ? settlementNameById.get(old.payment_terms) : null
					)
				});
				const afterDeliveryDefault = defaultDeliveryAddress(old.direction, {
					warehouse: warehousePlace(warehouse),
					partyAddress: admitted.address,
					selfPickup: isSelfPickupTerms(
						after.payment_terms ? settlementNameById.get(after.payment_terms) : null
					)
				});
				const defaults = {
					// the address follows its default until the writer gives their own
					...(input.delivery_address === undefined &&
					(movedParty || movedWarehouse || movedTerms) &&
					(!old.delivery_address || old.delivery_address === beforeDeliveryDefault)
						? { delivery_address: afterDeliveryDefault }
						: {}),
					// a new party brings its own contact unless the writer names one
					...(movedParty && input.contact === undefined
						? { contact: contactOf(contacts.rows, after.party) }
						: {})
				};
				// a changed pricing basis re-prices every line through this order's layer (each line's own transform)
				const repriced =
					own.length && pricingBasis.some((k) => input[k] !== undefined && input[k] !== old[k])
						? {
								lines: {
									...input.lines,
									update: [
										// a line the save changes itself lets go too, unless the save says what it reserves
										...(input.lines?.update ?? []).map((update) =>
											movedRegion &&
											update.set.reserved === undefined &&
											own.some((l) => l.id === update.target.id && Number(l.reserved) > 0)
												? { ...update, set: { ...update.set, reserved: '0.000' } }
												: update
										),
										...own
											.filter((l) => !input.lines?.update?.some((u) => u.target.id === l.id))
											.map((l) => ({
												target: { id: l.id, revision: l.revision },
												set: {
													quantity: l.quantity,
													...(movedRegion && Number(l.reserved) > 0 ? { reserved: '0.000' } : {})
												}
											}))
									]
								}
							}
						: {};
				// an order shipping in one batch moves it with its own date; several batches keep theirs
				const batches = groupsOf.get(old.id) ?? [];
				const [only] = batches;
				const rebatched =
					only && batches.length === 1 && due && movedDue && !input.groups
						? {
								groups: {
									update: [
										{
											target: { id: only.id, revision: only.revision },
											set: { estimated_delivery_date: due }
										}
									]
								}
							}
						: {};
				const common = {
					...input,
					...defaults,
					...repriced,
					...rebatched,
					// A changed owner needs a fresh match from Kingdee before commission is payable.
					...(old.kingdee && old.owner !== after.owner
						? { kingdee: { ...old.kingdee, owner_verified: false } }
						: {}),
					...(old.owner !== after.owner
						? { owner_name: movedOwnerNameById.get(after.owner) ?? null }
						: {}),
					ledger: admitted.source,
					...(movedParty ? { party_name: admitted.name } : {})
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
				const profile = profileOf.get(old.owner);
				if (write_target && !(profile?.kingdee_employee_id && profile.kingdee_department_id))
					return yield* ctx.refuse('errors.kingdee_owner_unbound');
				if (
					write_target &&
					old.logistics_handler &&
					!profileOf.get(old.logistics_handler)?.kingdee_biller_id
				)
					return yield* ctx.refuse('errors.kingdee_logistics_unbound', {
						field: 'logistics_handler'
					});
				transformed.push({
					...common,
					source_order_key: old.source_order_key ?? crypto.randomUUID(),
					party_name: admitted.name,
					write_target
				});
			}
			// an order moved to another day or salesperson, or taken back from the archive, sells there what this save leaves
			// of its lines; a line that is added or raised is held to the limit by its own transform
			const selling = changes.flatMap(({ before, set, after }, row): Selling[] => {
				if (after.direction !== 'sales' || after.archived) return [];
				if (
					!before.archived &&
					before.owner === after.owner &&
					before.ordered_on === after.ordered_on
				)
					return [];
				const gone = new Set((set.lines?.delete ?? []).map((line) => line.id));
				const written = new Map(
					(set.lines?.update ?? []).map((line) => [line.target.id, line.set.quantity])
				);
				return (byOrder.get(before.id) ?? [])
					.filter((line) => !gone.has(line.id))
					.map(({ id, unit, quantity }) => ({
						row,
						line: id,
						owner: after.owner,
						on: after.ordered_on,
						quantity: written.get(id) ?? quantity,
						unit,
						was: before.archived
							? null
							: { owner: before.owner, on: before.ordered_on, quantity, unit }
					}));
			});
			const over =
				ctx.actor.kind === 'system' ? null : yield* overSellingLimit(ctx, limits.rows, selling);
			if (over)
				return yield* ctx.refuse('errors.selling_limit', { row: over.row, values: over.values });
			const holding = letGo.filter((line) => Number(line.reserved) > 0);
			return holding.length > 0 ? { sets: transformed, with: released(holding) } : transformed;
		},
		effect: function* (changes, ctx) {
			const facts = yield* headerFacts(ctx, changes);
			// Merge any lines added, edited or removed in the same nested `orders.update` transaction into this single notice.
			const updatedOrderIds = changes.map(({ after }) => after.id);
			const currentLines =
				updatedOrderIds.length > 0
					? yield* ctx.query.order_lines({
							name: 'row',
							where: { order: { in: updatedOrderIds } },
							limit: 10_000
						})
					: { rows: [] };
			const currentByOrder = Map.groupBy(currentLines.rows, (line) => line.order);
			const editedLineIds: Id<'order_lines'>[] = [];
			const beforeTimes: Row<'orders'>['updated_at'][] = [];
			for (const [i, { before, after }] of changes.entries()) {
				if (!facts[i]) continue;
				const lines = currentByOrder.get(after.id) ?? [];
				const updated = lines.filter(
					(line) => line.updated_at === after.updated_at && line.created_at !== after.updated_at
				);
				if (updated.length > 0 && before.updated_at < after.updated_at) {
					beforeTimes.push(before.updated_at);
					for (const line of updated) editedLineIds.push(line.id);
				}
			}
			const earliestBefore = beforeTimes.toSorted()[0];
			const prevLinesRead =
				earliestBefore !== undefined && editedLineIds.length > 0
					? yield* ctx.query.order_lines({
							name: 'row',
							where: { id: { in: [...new Set(editedLineIds)] } },
							as_of: earliestBefore,
							limit: editedLineIds.length
						})
					: { rows: [] };
			const prevById = new Map(prevLinesRead.rows.map((line) => [line.id, line]));
			const extraLineFacts = new Map<Id<'orders'>, string[]>();
			for (const [i, { after }] of changes.entries()) {
				if (!facts[i]) continue;
				const lines = currentByOrder.get(after.id) ?? [];
				const added: string[] = [];
				for (const line of lines) {
					if (line.created_at === after.updated_at && line.created_at !== after.created_at) {
						added.push(`+ ${lineFact(line)}`);
					} else if (line.updated_at === after.updated_at && line.updated_at !== after.created_at) {
						const old = prevById.get(line.id);
						if (old) added.push(...lineFacts(old, line));
					}
				}
				if (added.length > 0) extraLineFacts.set(after.id, added);
			}
			// `kingdee_order_status` tells of its own, since it knows who asked for it
			const byStatus =
				ctx.actor.kind === 'system' &&
				'automation' in ctx.actor.by &&
				ctx.actor.by.automation === 'kingdee_order_status';
			const events = changes.flatMap(({ before, after }, i): readonly DirectOrderEvent[] => {
				const order = after.id;
				const edit = facts[i];
				const lineChanges = extraLineFacts.get(order) ?? [];
				const combined = [...(edit ?? []), ...lineChanges];
				return [
					...(combined.length > 0
						? [
								{
									action: 'edited' as const,
									order,
									facts: combined,
									...(after.owner === before.owner ? {} : { former_owner: before.owner }),
									recordIds: [order],
									at: after.updated_at,
									dedupe: `edited:${order}:${after.revision}`
								}
							]
						: []),
					...(!before.linked && after.linked
						? [
								{
									action: 'sent' as const,
									order,
									recordIds: [order],
									at: after.updated_at,
									dedupe: `sent:${order}:${after.revision}`
								}
							]
						: []),
					...(!byStatus && kingdeeEnded(after) && !kingdeeEnded(before)
						? [
								{
									action: 'ended' as const,
									order,
									recordIds: [order],
									at: after.updated_at,
									dedupe: `ended:${order}:${after.revision}`
								}
							]
						: []),
					...(after.archived === before.archived
						? []
						: [
								{
									action: after.archived ? ('archived' as const) : ('restored' as const),
									order,
									recordIds: [order],
									at: after.updated_at,
									dedupe: `${after.archived ? 'archived' : 'restored'}:${order}:${after.revision}`
								}
							])
				];
			});
			yield* withOrderNotices(
				ctx,
				Effect.gen(function* () {
					const notices = yield* OrderNoticeService;
					yield* notices.notifyOrders(events);
				})
			);
			// an order voided or closed in Kingdee lets go of what its lines reserve; a sync writes only its own model,
			// so this follows its write
			const ended = changes.flatMap(({ before, after }) =>
				kingdeeEnded(after) && !kingdeeEnded(before) ? [after.id] : []
			);
			if (ended.length > 0) {
				const holding = yield* ctx.query.order_lines({
					name: 'row',
					where: { order: { in: ended }, reserved: { gt: '0' } },
					limit: 10_000
				});
				if (holding.rows.length > 0)
					yield* ctx.update.order_lines(
						holding.rows.map(({ id, revision }) => ({
							target: { id, revision },
							set: { reserved: '0' }
						}))
					);
			}
		}
	},
	// an own draft's delete is judged by its holders' policies; its lines go with it
	delete: {
		effect: function* (changes, ctx) {
			const handlers = [
				...new Set(changes.flatMap(({ before }) => before.logistics_handler ?? []))
			];
			const sys_user =
				handlers.length > 0
					? yield* ctx.query.sys_user({
							name: 'default',
							where: { id: { in: handlers } },
							limit: handlers.length
						})
					: { rows: [] };
			yield* withOrderNotices(
				ctx,
				Effect.gen(function* () {
					const notices = yield* OrderNoticeService;
					yield* notices.notifyOrders(
						changes.map(({ before }) => ({
							action: 'deleted' as const,
							order: null,
							former_owner: before.owner,
							named: orderTitle(
								before,
								sys_user.rows.flatMap(({ id, name }) =>
									id === before.logistics_handler ? [name] : []
								)
							),
							recordIds: [before.id],
							at: ctx.now,
							dedupe: `deleted:${before.id}`
						}))
					);
				})
			);
		}
	}
});
