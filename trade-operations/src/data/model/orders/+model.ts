import {
	defaultDeliveryAddress,
	isSelfPickupTerms,
	orderTrade,
	warehousePlace
} from '../../../service/order_trade/+service.js';
import {
	admitPartyCheck,
	collectOrderUpdateLookups,
	contactOf,
	evaluateOrderUpdates,
	ORDER_TERMS,
	type OrderUpdateRefusal
} from '../../../service/order_update/+service.js';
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
} from '../../../service/order_review/+service.js';
import { kingdeeEnded } from '../../../service/order_state/+service.js';
import { lineFact, lineFacts, moved, orderTitle } from '../../../service/order_notices/+service.js';
import {
	OrderNoticeService,
	withOrderNotices,
	type DirectOrderEvent
} from '../../../service/order_notices/io.js';
import { reservedGone, overSellingLimit } from '../../../service/reservation/io.js';
import { sellingLimitsRead } from '../../../service/reservation/+service.js';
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
import { scopedFloors } from '../../../service/commercial/io.js';
const terms = ORDER_TERMS;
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
const refuseOrderUpdate = (refusal: OrderUpdateRefusal, ctx: Pick<WriteCtx<'orders'>, 'refuse'>) =>
	ctx.refuse(refusal.key, {
		...(refusal.row === undefined ? {} : { row: refusal.row }),
		...(refusal.field === undefined ? {} : { field: refusal.field })
	});
/** The party and warehouse an order names must be active, match its direction, and share the party's ledger. */
const admitParty = Effect.fnUntraced(function* <
	P extends Pick<StoredRow<'parties'>, 'active' | 'kind' | 'source' | 'name' | 'address'>
>(
	ctx: WriteCtx<'orders'>,
	party: P | undefined,
	direction: Row<'orders'>['direction'],
	warehouse: Pick<StoredRow<'warehouses'>, 'source'> | undefined
) {
	const check = admitPartyCheck(party, direction, warehouse);
	if (!check.ok) return yield* refuseOrderUpdate(check, ctx);
	return check.party;
});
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
				case 'payment_time':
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
		// Optional payment date printed in Contract Clause 5 (`五、付款时间`); does not alter AR aging
		payment_time: {
			kind: 'date',
			optional: true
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
		// workspace-internal note for Sales/Manager coordination (e.g., urgent transfer requests); NEVER printed on contracts or quotations
		internal_memo: {
			kind: 'text',
			optional: true
		},
		// workspace-local logistics & settlement charges (in ledger base currency, e.g. CNY; never written to Kingdee)
		logistics_fee: { kind: 'decimal', scale: 2, min: 0, optional: true },
		other_freight: { kind: 'decimal', scale: 2, min: 0, optional: true },
		acceptance_discount_fee: { kind: 'decimal', scale: 2, min: 0, optional: true },
		// optional reference/estimated FX rate on foreign-currency POs (估算汇率/物流参考汇率); falls back to Kingdee FX rate
		estimated_fx_rate: { kind: 'decimal', scale: 6, min: 0, optional: true },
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
		// Requested Kingdee lifecycle action pushed through `orders/+kingdee.sync.ts` `write` and cleared once Kingdee confirms.
		kingdee_action: {
			hidden: true,
			kind: 'enum',
			values: ['void', 'close'],
			optional: true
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
				packaging: { fields: ['name'] },
				purchase_order: {
					fields: ['number', 'ordered_on', 'currency', 'kingdee'],
					lines: { fields: ['product', 'unit_price', 'currency', 'unit'] }
				},
				purchase_order_line: { fields: ['product', 'unit_price', 'currency', 'unit'] },
				purchase_links: {
					fields: [
						'id',
						'purchase_order',
						'purchase_order_line',
						'external_po_no',
						'allocated_qty'
					],
					purchase_order: {
						fields: ['number', 'ordered_on', 'currency', 'kingdee'],
						lines: { fields: ['product', 'unit_price', 'currency', 'unit'] }
					},
					purchase_order_line: { fields: ['product', 'unit_price', 'currency', 'unit'] }
				}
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
		// unified finance contract-to-settlement master ledger (sales contract + linked PO + settlement)
		ledger: {
			fields: [
				'number',
				'direction',
				'linked',
				'voided',
				'ordered_on',
				'estimated_delivery_date',
				'currency',
				'party_order_no',
				'owner_name',
				'trade',
				'kingdee',
				'logistics_fee',
				'other_freight',
				'acceptance_discount_fee'
			],
			party: { fields: ['name', 'related_party'] },
			payment_terms: { fields: ['name'] },
			logistics_handler: { fields: ['name'] },
			lines: {
				fields: [
					'product_name',
					'product_spec',
					'unit',
					'quantity',
					'unit_price',
					'shipped_quantity',
					'net',
					'tax',
					'total',
					'purchase_order_no'
				],
				group: { fields: ['estimated_delivery_date', 'arrived_on'] },
				packaging: { fields: ['name'] },
				product: {
					fields: ['category', 'brand_en'],
					brand: { fields: ['name'] }
				},
				purchase_order: {
					fields: [
						'number',
						'ordered_on',
						'party_name',
						'party_order_no',
						'currency',
						'tax_inclusive',
						'kingdee',
						'estimated_fx_rate'
					],
					payment_terms: { fields: ['name'] },
					lines: {
						fields: [
							'product',
							'quantity',
							'unit',
							'unit_price',
							'tax_rate',
							'net',
							'tax',
							'total',
							'currency'
						]
					},
					transactions: {
						fields: ['kind', 'reference', 'status', 'issued_on', 'total']
					}
				},
				purchase_order_line: {
					fields: [
						'product',
						'quantity',
						'unit',
						'unit_price',
						'tax_rate',
						'net',
						'tax',
						'total',
						'currency'
					]
				},
				purchase_links: {
					fields: [
						'id',
						'purchase_order',
						'purchase_order_line',
						'external_po_no',
						'allocated_qty'
					],
					purchase_order: {
						fields: [
							'number',
							'ordered_on',
							'party_name',
							'party_order_no',
							'currency',
							'tax_inclusive',
							'kingdee',
							'estimated_fx_rate'
						],
						payment_terms: { fields: ['name'] },
						lines: {
							fields: [
								'product',
								'quantity',
								'unit',
								'unit_price',
								'tax_rate',
								'net',
								'tax',
								'total',
								'currency'
							]
						}
					},
					purchase_order_line: {
						fields: [
							'product',
							'quantity',
							'unit',
							'unit_price',
							'tax_rate',
							'net',
							'tax',
							'total',
							'currency'
						]
					}
				}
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
				'payment_time',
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
		// what open stock commitments need from an order: its Kingdee id, side, warehouse and archived flag
		placement: {
			fields: ['ledger', 'direction', 'warehouse', 'archived', 'active', 'kingdee_fid']
		},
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
				'kingdee_action',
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
				'kingdee_action',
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
			logistics_handler: { fields: ['name'] },
			party: { fields: logisticsParty },
			groups: { fields: logisticsOrderGroup },
			lines: {
				fields: logisticsLine,
				group: { fields: ['sequence', 'estimated_delivery_date', 'arrived_on'] },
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
		by_direction_active_date: { on: ['direction', 'active', 'ordered_on', 'number'] },
		by_party: { on: ['party'] },
		by_owner: { on: ['owner'] },
		by_active_direction: { on: ['direction', 'active', 'linked'] },
		by_ledger_kingdee_fid: { on: ['ledger', 'kingdee_fid'] }
	},
	create: {
		// each line prices itself in its own `create.transform`, after this one
		fields: [
			...terms,
			'internal_memo',
			'logistics_fee',
			'other_freight',
			'acceptance_discount_fee',
			'estimated_fx_rate',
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
				'estimated_payment_date',
				'purchase_order',
				'purchase_order_line',
				'purchase_order_no',
				'reserved',
				'line_key',
				'source_entry_id'
			],
			purchase_links: {
				fields: ['purchase_order', 'purchase_order_line', 'external_po_no', 'allocated_qty']
			}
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
			'internal_memo',
			'logistics_fee',
			'other_freight',
			'acceptance_discount_fee',
			'estimated_fx_rate',
			'linked',
			'archived',
			'source_order_key',
			'kingdee',
			'kingdee_action',
			'party_name',
			'owner_name'
		],
		groups: {
			fields: ['sequence', 'estimated_delivery_date', 'arrived_on']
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
				'estimated_payment_date',
				'purchase_order',
				'purchase_order_line',
				'purchase_order_no',
				'reserved'
			],
			purchase_links: {
				fields: ['purchase_order', 'purchase_order_line', 'external_po_no', 'allocated_qty']
			}
		},
		transform: function* (changes, ctx) {
			if (ctx.approving) {
				// what the order's lines reserve must still fit in Kingdee's stock and Available in their regions
				yield* reservedGone(ctx, { orders: changes.map(({ after }) => after.id) });
				return changes.map(({ set }) => set);
			}
			// the Kingdee sync writes what the SO or PO holds
			if (ctx.actor.kind === 'system' && 'sync' in ctx.actor.by)
				return changes.map(({ set }) => set);
			if (
				changes.some(
					({ before }) => !before.linked && before.source_order_key?.startsWith('kingdee:')
				)
			)
				return yield* ctx.refuse('errors.evidence_sealed');

			const lookups = collectOrderUpdateLookups(changes);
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
								where: { id: { in: lookups.partyIds } },
								limit: Math.max(1, lookups.partyIds.length)
							}),
							order_lines: ctx.query.order_lines({
								name: 'row',
								where: { order: { in: lookups.ids } }
							}),
							order_groups: ctx.query.order_groups({
								name: 'row',
								where: { order: { in: lookups.ids } },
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
								where: { id: { in: lookups.warehouseIds } },
								limit: Math.max(1, lookups.warehouseIds.length)
							}),
							contacts: ctx.query.contacts(contactsRead(lookups.partyIds, lookups.contactIds)),
							settlements: ctx.query.settlements({
								name: 'default',
								where: { id: { in: lookups.settlementIds } },
								limit: Math.max(1, lookups.settlementIds.length)
							}),
							sys_integration: ctx.query.sys_integration({
								name: 'default',
								where: { id: { in: lookups.ledgerIds }, integration: { eq: 'kingdee' } },
								limit: Math.max(1, lookups.ledgerIds.length)
							}),
							user_profiles: ctx.query.user_profiles({
								name: 'row',
								where: { user_id: { in: lookups.namedIds } },
								limit: Math.max(1, lookups.namedIds.length)
							}),
							sys_user: ctx.query.sys_user({
								name: 'default',
								where: { id: { in: lookups.movedOwnerIds } },
								limit: Math.max(1, lookups.movedOwnerIds.length)
							})
						},
						{ concurrency: 'unbounded' }
					),
					staffOf(ctx, lookups.handlerIds)
				],
				{ concurrency: 'unbounded' }
			);

			const config = settings.rows[0];
			const byOrder = Map.groupBy(lines.rows, (line) => line.order);
			const byWarehouse = new Map(warehouses.rows.map((row) => [row.id, row]));
			const byLedger = new Map(ledgers.rows.map((row) => [row.id, orderSetup(row.configuration)]));
			const confirmingProducts = [
				...new Set(
					lookups.confirming.flatMap((order) => (byOrder.get(order.id) ?? []).map((l) => l.product))
				)
			];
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
								lookups.confirming.flatMap((order) => {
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

			const evaluated = evaluateOrderUpdates({
				changes,
				isSystemActor: ctx.actor.kind === 'system',
				handlers: handlers.rows,
				teams: teams.rows,
				parties: parties.rows,
				byOrder,
				groupsOf: Map.groupBy(orderGroups.rows, (group) => group.order),
				config,
				byWarehouse,
				contacts: contacts.rows,
				profileOf: new Map(profiles.rows.map((row) => [row.user_id, row])),
				termsById: new Map(
					settlements.rows.filter((row) => row.active).map((row) => [row.id, row.code])
				),
				settlementNameById: new Map(settlements.rows.map((row) => [row.id, row.name])),
				movedOwnerNameById: new Map(movedOwners.rows.map((u) => [u.id, u.name])),
				activeProducts: new Set(products.rows.filter((row) => row.active).map((row) => row.id)),
				floors,
				resolveMapping: ({ ledger, direction, currency, termsCode, audited }) => {
					const setup = byLedger.get(ledger);
					if (!setup || (setup.kind === 'incomplete' && setup.field === 'writeAccount'))
						return { kind: 'none' };
					const mapping = orderMapping(setup, direction, currency, termsCode, audited);
					return mapping.kind === 'incomplete'
						? { kind: 'incomplete', key: orderSetupMessage(mapping.field) }
						: { kind: 'ready', target: mapping.target };
				},
				newSourceKey: () => crypto.randomUUID()
			});
			if (!evaluated.ok) return yield* refuseOrderUpdate(evaluated, ctx);

			const over =
				ctx.actor.kind === 'system'
					? null
					: yield* overSellingLimit(ctx, limits.rows, evaluated.selling);
			if (over)
				return yield* ctx.refuse('errors.selling_limit', { row: over.row, values: over.values });
			return evaluated.holding.length > 0
				? { sets: evaluated.transformed, with: released(evaluated.holding) }
				: evaluated.transformed;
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
					...(kingdeeEnded(after) && !kingdeeEnded(before)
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
