import { orderTrade } from '../../../service/order_trade/+service.js';
import {
	collectOrderCreateLookups,
	collectOrderUpdateLookups,
	evaluateOrderCreates,
	evaluateOrderUpdates,
	hasSealedKingdeeDraft,
	isOrderSyncActor,
	ORDER_TERMS,
	orderUpdateTransformResult,
	planConfirmingReads,
	type OrderMappingResolution,
	type OrderSellingDelta,
	type OrderUpdateRefusal
} from '../../../service/order_update/+service.js';
import {
	logisticsTeams,
	logisticsAssignments,
	logisticsDocument,
	logisticsLine,
	logisticsOrder,
	logisticsOrderGroup,
	logisticsParty
} from '../../../service/order_review/+service.js';
import {
	byOf,
	formatOrderHeaderFacts,
	orderTitle,
	planOrderHeaderFactLookups
} from '../../../service/order_notices/+service.js';
import { kingdeeEnded } from '../../../service/order_state/+service.js';
import { OrderNoticeService, withOrderNotices } from '../../../service/order_notices/io.js';
import { reservedGone, overSellingLimit } from '../../../service/reservation/io.js';
import { sellingLimitsRead, type SellingLimit } from '../../../service/reservation/+service.js';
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
const autoBrandLookup = (ctx: WriteCtx<'orders'>, productIds: readonly Id<'products'>[]) =>
	productIds.length
		? Effect.all(
				{
					products: ctx.query.products({
						name: 'row',
						where: { id: { in: [...productIds] } },
						limit: productIds.length
					}),
					brand_assignments: ctx.query.brand_assignments(logisticsAssignments)
				},
				{ concurrency: 'unbounded' }
			)
		: Effect.succeed({ products: { rows: [] }, brand_assignments: { rows: [] } });
const productsByIds = (ctx: WriteCtx<'orders'>, productIds: readonly Id<'products'>[]) =>
	productIds.length
		? ctx.query.products({
				name: 'row',
				where: { id: { in: [...productIds] } },
				limit: productIds.length
			})
		: Effect.succeed({ rows: [] });
const resolveLedgerMapping = (
	byLedger: ReadonlyMap<StoredRow<'orders'>['ledger'], ReturnType<typeof orderSetup>>,
	input: {
		readonly ledger: StoredRow<'orders'>['ledger'];
		readonly direction: Row<'orders'>['direction'];
		readonly currency: Row<'orders'>['currency'];
		readonly termsCode: string;
		readonly audited: boolean;
	}
): OrderMappingResolution => {
	const setup = byLedger.get(input.ledger);
	if (!setup || (setup.kind === 'incomplete' && setup.field === 'writeAccount'))
		return { kind: 'none' };
	const mapping = orderMapping(
		setup,
		input.direction,
		input.currency,
		input.termsCode,
		input.audited
	);
	return mapping.kind === 'incomplete'
		? { kind: 'incomplete', key: orderSetupMessage(mapping.field) }
		: { kind: 'ready', target: mapping.target };
};
const checkSellingLimit = (
	ctx: WriteCtx<'orders'>,
	limits: readonly SellingLimit[],
	selling: readonly OrderSellingDelta[]
) => (ctx.actor.kind === 'system' ? Effect.succeed(null) : overSellingLimit(ctx, limits, selling));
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
	const plan = planOrderHeaderFactLookups(changes, ctx.actor.kind === 'system');
	const read = yield* Effect.all(
		{
			warehouses: ctx.query.warehouses({
				name: 'row',
				where: { id: { in: [...plan.warehouses] } },
				limit: Math.max(1, plan.warehouses.length)
			}),
			sys_user: ctx.query.sys_user({
				name: 'default',
				where: { id: { in: [...plan.members] } },
				limit: Math.max(1, plan.members.length)
			}),
			settlements: ctx.query.settlements({
				name: 'default',
				where: { id: { in: [...plan.settlements] } },
				limit: Math.max(1, plan.settlements.length)
			}),
			contacts: ctx.query.contacts({
				name: 'row',
				where: { id: { in: [...plan.contacts] } },
				limit: Math.max(1, plan.contacts.length)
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
	return formatOrderHeaderFacts(changes, plan.edits, names);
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
		// Settlement instrument (付款方式): wire transfer, acceptance draft, or combination
		payment_method: {
			kind: 'enum',
			values: ['wire_transfer', 'acceptance', 'wire_and_acceptance', 'wire_or_acceptance'],
			optional: true
		},
		// Sales order documentation source: our sales contract vs customer's purchase order (客户PO)
		order_source: {
			kind: 'enum',
			values: ['sales_contract', 'customer_po'],
			optional: true
		},
		// Customer PO files uploaded directly on the order when documented by customer PO
		customer_po_files: {
			kind: 'file',
			accept: ['application/pdf', 'image/jpeg', 'image/png'],
			max: '20MiB',
			many: true,
			optional: true
		},
		// Kingdee's settlement method (结算方式), written to the SO or PO; archived/inactive terms stay resolvable on historical orders while pickers & new writes filter them out.
		payment_terms: {
			kind: 'ref',
			to: 'settlements',
			optional: true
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
		// workspace-local logistics carrier & charges (never written to Kingdee)
		logistics_carrier: {
			kind: 'ref',
			to: 'logistics_carriers',
			optional: true,
			where: { active: { eq: true } }
		},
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
			payment_terms: { fields: ['code', 'name', 'active', 'archived'] },
			contact: { fields: ['name', 'phone', 'email'] },
			warehouse: { fields: ['name', 'address', 'address_override', 'group_code'] },
			logistics_carrier: { fields: ['name'] },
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
					'tax_rate',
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
					},
					source_payments: {
						fields: [
							'invoice',
							'order',
							'reference',
							'offset_against',
							'kind',
							'currency',
							'amount',
							'settled_on',
							'received_on',
							'active'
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
						},
						transactions: {
							fields: ['kind', 'reference', 'status', 'issued_on', 'total']
						},
						source_payments: {
							fields: [
								'invoice',
								'order',
								'reference',
								'offset_against',
								'kind',
								'currency',
								'amount',
								'settled_on',
								'received_on',
								'active'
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
				fields: [
					'kind',
					'reference',
					'status',
					'credit_note',
					'debit_note',
					'original_invoice',
					'issued_on',
					'due_on',
					'total',
					'items'
				]
			},
			source_payments: {
				fields: [
					'invoice',
					'order',
					'reference',
					'offset_against',
					'kind',
					'currency',
					'amount',
					'settled_on',
					'received_on',
					'active'
				]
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
				'payment_method',
				'order_source',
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
			lines: {
				fields: ['source_entry_id', 'product_name', 'unit', 'net', 'tax'],
				product: { fields: ['external_code'] }
			}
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
			payment_terms: { fields: ['code', 'name', 'active', 'archived'] }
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
			warehouse: { fields: ['name', 'address', 'address_override'] },
			logistics_carrier: { fields: ['name'] }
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
			'customer_po_files',
			'internal_memo',
			'logistics_carrier',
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
			if (isOrderSyncActor(ctx.actor)) return changes.map(({ set }) => set);
			const lookups = collectOrderCreateLookups(changes);
			if (!lookups.ok) return yield* refuseOrderUpdate(lookups, ctx);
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
								where: { id: { in: [...lookups.partyIds] } },
								limit: Math.max(1, lookups.partyIds.length)
							}),
							warehouses: ctx.query.warehouses({
								name: 'row',
								where: { id: { in: [...lookups.warehouseIds] } },
								limit: Math.max(1, lookups.warehouseIds.length)
							}),
							contacts: ctx.query.contacts(contactsRead(lookups.partyIds, lookups.contactIds)),
							settlements: ctx.query.settlements({
								name: 'default',
								where: { id: { in: [...lookups.settlementIds] } },
								limit: Math.max(1, lookups.settlementIds.length)
							}),
							sys_user: ctx.query.sys_user({
								name: 'default',
								where: { id: { in: [...lookups.ownerIds] } },
								limit: Math.max(1, lookups.ownerIds.length)
							})
						},
						{ concurrency: 'unbounded' }
					),
					autoBrandLookup(ctx, lookups.lineProductIds),
					staffOf(ctx, lookups.handlerIds)
				],
				{ concurrency: 'unbounded' }
			);
			const evaluated = evaluateOrderCreates({
				changes,
				parties: parties.rows,
				warehouses: warehouses.rows,
				contacts: contacts.rows,
				settlements: settlements.rows,
				ownerUsers: ownerUsers.rows,
				products: autoLookup.products.rows,
				brandAssignments: autoLookup.brand_assignments.rows,
				handlers: handlers.rows,
				teams: teams.rows,
				newSourceKey: () => crypto.randomUUID()
			});
			if (!evaluated.ok) return yield* refuseOrderUpdate(evaluated, ctx);
			return evaluated.sets;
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
			'customer_po_files',
			'internal_memo',
			'logistics_carrier',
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
			if (isOrderSyncActor(ctx.actor)) return changes.map(({ set }) => set);
			if (hasSealedKingdeeDraft(changes)) return yield* ctx.refuse('errors.evidence_sealed');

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
			const confirmingRead = planConfirmingReads(
				lookups.confirming,
				byOrder,
				byWarehouse,
				config?.floor_rule
			);
			const [products, floors] = yield* Effect.all(
				[
					productsByIds(ctx, confirmingRead.productIds),
					scopedFloors(ctx, confirmingRead.floorQueries)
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
				termsById: new Map(settlements.rows.map((row) => [row.id, row.code])),
				selectableSettlements: new Set(
					settlements.rows.filter((row) => row.active && !row.archived).map((row) => row.id)
				),
				settlementNameById: new Map(settlements.rows.map((row) => [row.id, row.name])),
				movedOwnerNameById: new Map(movedOwners.rows.map((u) => [u.id, u.name])),
				activeProducts: new Set(products.rows.filter((row) => row.active).map((row) => row.id)),
				floors,
				resolveMapping: (input) => resolveLedgerMapping(byLedger, input),
				newSourceKey: () => crypto.randomUUID()
			});
			if (!evaluated.ok) return yield* refuseOrderUpdate(evaluated, ctx);

			const over = yield* checkSellingLimit(ctx, limits.rows, evaluated.selling);
			if (over)
				return yield* ctx.refuse('errors.selling_limit', { row: over.row, values: over.values });
			return orderUpdateTransformResult(evaluated.transformed, evaluated.holding);
		},
		effect: function* (changes, ctx) {
			const facts = yield* headerFacts(ctx, changes);
			const actorUser = byOf(ctx.actor);
			const items = changes.map(({ before, after }, i) => ({
				id: after.id,
				revision: after.revision,
				before_owner: before.owner,
				after_owner: after.owner,
				before_linked: before.linked,
				after_linked: after.linked,
				before_archived: before.archived,
				after_archived: after.archived,
				before_ended: kingdeeEnded(before),
				after_ended: kingdeeEnded(after),
				created_at: after.created_at,
				before_updated_at: before.updated_at,
				after_updated_at: after.updated_at,
				has_facts: facts[i] !== null,
				facts: [...(facts[i] ?? [])]
			}));
			if (items.length > 0) {
				yield* ctx.schedule('order_followups', {
					task: {
						kind: 'orders_updated',
						...(actorUser ? { actor_user: actorUser } : {}),
						items
					}
				});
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
