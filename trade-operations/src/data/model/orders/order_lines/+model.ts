import { logisticsLine } from '../../../../lib/logistics.js';
import { kingdeeEnded, lineDeletes, pureReserveUpdate } from '../../../../lib/order-review.js';
import { deliveryOn } from '../../../../lib/order-trade.js';
import {
	computeOpenQty,
	DEFAULT_RESERVATION_WINDOW_DAYS,
	formatQty,
	isOrderActive,
	isWithinReservationWindow,
	validateReservationBatch,
	type ReservationCandidate
} from '../../../../lib/stock-reservations.js';
import { type Id, model, msg, type StoredRow, type WriteCtx } from '@norbital-ai/fuselage';
import { BigDecimal, Effect } from 'effect';
import {
	floorFor,
	floorNetInUnit,
	price,
	numeric,
	quoteBelowFloor,
	scopedFloors
} from '../../../../lib/commercial.js';
import {
	printValueKind,
	orderedPrintValues,
	validPrintValues
} from '../../../../lib/print-details.js';

const sameNumber = (left: string, right: string) =>
	BigDecimal.equals(BigDecimal.fromStringUnsafe(left), BigDecimal.fromStringUnsafe(right));
const cells = ['quantity', 'unit_price', 'discount_pct', 'tax_rate'] as const;
// what Kingdee takes on an order it has audited, as a note
const notes = ['packaging', 'purchase_order_no'] as const;
// what `priced` derives, from the Kingdee read's own amounts where it brings the line in
const derived = [
	'product_code',
	'product_name',
	'product_spec',
	'unit',
	'currency',
	'net',
	'tax',
	'total',
	'floor_net',
	'floor_on'
] as const;
/** One line to price: its order and product, the cells the writer sent, and the stored line an update changes. */
type Pricing = {
	readonly order: Id<'orders'>;
	readonly group: Id<'order_groups'> | null;
	readonly batch_sequence?: number | null;
	readonly product: Id<'products'>;
	readonly cells: { readonly [K in (typeof cells)[number]]?: string | null } & {
		readonly print_values?: StoredRow<'order_lines'>['print_values'];
	} & Partial<Pick<StoredRow<'order_lines'>, (typeof notes)[number]>>;
	readonly before: StoredRow<'order_lines'> | null;
	readonly source_entry_id?: string | null;
	/** Kingdee's amounts for a line its read brings in: they stand, whatever price they were computed from. */
	readonly held?: Amounts | undefined;
};
type Amounts = Pick<StoredRow<'order_lines'>, 'net' | 'tax' | 'total'>;
/** The amounts of a line the Kingdee read writes, which binds it to its entry. */
const heldBy = (
	ctx: WriteCtx<'order_lines'>,
	{
		source_entry_id,
		net,
		tax,
		total
	}: Partial<Amounts> & { readonly source_entry_id?: string | null }
): Amounts | undefined =>
	ctx.actor.kind === 'system' && source_entry_id && net != null && tax != null && total != null
		? { net, tax, total }
		: undefined;
/**
 * Prices every line against its draft order's currency, ledger and floor catalogue (one batch of reads for the whole act):
 * the catalogue fills a missing price and tax rate, and a line keeps the product facts it was created with.
 */
const priced = Effect.fnUntraced(function* (
	ctx: WriteCtx<'order_lines'>,
	lines: readonly Pricing[]
) {
	const productIds = [...new Set(lines.flatMap((l) => (l.product ? [l.product] : [])))];
	const groupIds = [...new Set(lines.flatMap((l) => (l.group ? [l.group] : [])))];
	// an order or group created with its lines in the same act is read as the act leaves it
	const ids = [...new Set(lines.flatMap((l) => (l.order ? [l.order] : [])))];
	const {
		orders: { rows: orders },
		products,
		commercial_settings: settings
	} = yield* ctx.query({
		orders: {
			where: { id: { in: ids } },
			fields: [
				'archived',
				'linked',
				'kingdee',
				'source_order_key',
				'ledger',
				'currency',
				'direction',
				'warehouse',
				'ordered_on',
				'estimated_delivery_date',
				'trade',
				'tax_inclusive'
			],
			as_of: 'act',
			limit: Math.max(1, ids.length)
		},
		products: {
			where: { id: { in: productIds } },
			fields: [
				'active',
				'source',
				'currency',
				'unit_price',
				'tax_rate',
				'unit',
				'external_code',
				'name',
				'spec'
			],
			limit: Math.max(1, productIds.length)
		},
		commercial_settings: {
			where: { code: { eq: 'default' } },
			fields: ['floor_rule', 'reservation_window_days'],
			limit: 1
		}
	});
	const needGroups = groupIds.length > 0 || lines.some((l) => l.batch_sequence != null);
	const groups = needGroups
		? (yield* ctx.query({
				order_groups: {
					where: { order: { in: ids } },
					fields: ['order', 'sequence', 'estimated_delivery_date'],
					as_of: 'act',
					limit: 10_000
				}
			})).order_groups.rows
		: [];
	const groupById = new Map(groups.map((g) => [g.id, g]));
	const groupByOrderSeq = new Map(groups.map((g) => [`${g.order}:${g.sequence}`, g]));
	const orderById = new Map(orders.map((o) => [o.id, o]));
	const windowDays = settings.rows[0]?.reservation_window_days ?? DEFAULT_RESERVATION_WINDOW_DAYS;
	// the Kingdee read brings lines in as Kingdee holds them
	const refuseBelow = settings.rows[0]?.floor_rule === 'refuse' && ctx.actor.kind !== 'system';
	// a sales order's lines are priced against the floors of its warehouse's region
	const sales = orders.filter((order) => order.direction === 'sales');
	const warehouseIds = [...new Set(sales.flatMap((order) => order.warehouse ?? []))];
	const { warehouses } = warehouseIds.length
		? yield* ctx.query({
				warehouses: {
					where: { id: { in: warehouseIds } },
					fields: ['group_code'],
					limit: warehouseIds.length
				}
			})
		: { warehouses: { rows: [] } };
	const groupOf = (warehouse: Id<'warehouses'> | null) =>
		warehouses.rows.find((v) => v.id === warehouse)?.group_code;
	const floors = yield* scopedFloors(
		ctx,
		sales.flatMap((order) => {
			const group = groupOf(order.warehouse);
			return group
				? [
						{
							currency: order.currency,
							group_code: group,
							on: order.ordered_on,
							products: lines.filter((l) => l.order === order.id).map((l) => l.product)
						}
					]
				: [];
		})
	);
	const out: (Pick<
		StoredRow<'order_lines'>,
		| 'source_entry_id'
		| 'quantity'
		| 'unit_price'
		| 'discount_pct'
		| 'tax_rate'
		| 'product_code'
		| 'product_name'
		| 'product_spec'
		| 'unit'
		| 'currency'
		| 'net'
		| 'tax'
		| 'total'
		| 'floor_net'
		| 'floor_on'
	> &
		Partial<Pick<StoredRow<'order_lines'>, 'print_values'>>)[] = [];
	for (const {
		order: orderId,
		group: groupId,
		batch_sequence: batchSeq,
		product: productId,
		cells: input,
		before: old,
		source_entry_id: requestedEntry,
		held
	} of lines) {
		const order = orderById.get(orderId);
		const product = products.rows.find((p) => p.id === productId);
		if (!order || order.archived) return yield* ctx.refuse('errors.order_archived');
		if (groupId !== null) {
			const group = groupById.get(groupId);
			if (!group || group.order !== orderId)
				return yield* ctx.refuse('errors.group_order_mismatch', { field: 'group' });
		} else if (batchSeq != null) {
			const matched = groupByOrderSeq.get(`${orderId}:${batchSeq}`);
			if (!matched) return yield* ctx.refuse('errors.group_order_mismatch', { field: 'group' });
		}
		if (
			!order.linked &&
			order.source_order_key?.startsWith('kingdee:') &&
			ctx.actor.kind !== 'system'
		)
			return yield* ctx.refuse('errors.evidence_sealed');
		if (!product || (!product.active && ctx.actor.kind !== 'system'))
			return yield* ctx.refuse('errors.product_inactive');
		if (product.source !== order.ledger)
			return yield* ctx.refuse('errors.ledger_mismatch', { field: 'product' });
		if (order.currency !== product.currency && input.unit_price == null && !old)
			return yield* ctx.refuse('errors.currency_price');
		const source_entry_id =
			requestedEntry !== undefined ? requestedEntry : (old?.source_entry_id ?? null);
		// only the Kingdee read binds a line to its SO entry
		if (source_entry_id !== (old?.source_entry_id ?? null) && ctx.actor.kind !== 'system')
			return yield* ctx.refuse('errors.evidence_sealed');
		const quantity = input.quantity ?? old?.quantity;
		const unit_price =
			input.unit_price ??
			old?.unit_price ??
			(order.direction === 'sales' ? product.unit_price : null);
		// the field's `default: 0` reaches the callback as a number, not its decimal text
		const discount_pct = String(input.discount_pct ?? old?.discount_pct ?? '0');
		const tax_rate = input.tax_rate ?? old?.tax_rate ?? product.tax_rate;
		const changedProduct = old != null && product.id !== old.product;
		const unit = changedProduct ? product.unit : (old?.unit ?? product.unit);
		if (unit == null || unit.trim() === '')
			return yield* ctx.refuse('errors.unit_mismatch', { field: 'product' });
		if (tax_rate == null) return yield* ctx.refuse('errors.percentage', { field: 'tax_rate' });
		if (
			quantity == null ||
			(ctx.actor.kind === 'system'
				? BigDecimal.isNegative(BigDecimal.fromStringUnsafe(quantity))
				: BigDecimal.isLessThanOrEqualTo(
						BigDecimal.fromStringUnsafe(quantity),
						BigDecimal.fromBigInt(0n)
					))
		)
			return yield* ctx.refuse('errors.quantity_positive', { field: 'quantity' });
		// Kingdee refuses these when the line reaches it
		if (
			ctx.actor.kind !== 'system' &&
			old &&
			notes.some((note) => input[note] !== undefined && input[note] !== old[note]) &&
			kingdeeEnded(order)
		)
			return yield* ctx.refuse('errors.kingdee_ended');
		if (
			ctx.actor.kind !== 'system' &&
			(!old ||
				cells.some((cell) => {
					const value = input[cell];
					return value != null && !sameNumber(value, old[cell]);
				}))
		) {
			if (kingdeeEnded(order)) return yield* ctx.refuse('errors.kingdee_ended');
			if (
				old &&
				!sameNumber(quantity, old.quantity) &&
				BigDecimal.isLessThan(
					BigDecimal.fromStringUnsafe(quantity),
					BigDecimal.fromStringUnsafe(old.shipped_quantity ?? '0')
				)
			)
				return yield* ctx.refuse('errors.quantity_shipped', { field: 'quantity' });
		}
		if (
			unit_price === null ||
			unit_price === undefined ||
			BigDecimal.isNegative(BigDecimal.fromStringUnsafe(unit_price))
		)
			return yield* ctx.refuse('errors.price_required', { field: 'unit_price' });
		if (
			BigDecimal.isNegative(BigDecimal.fromStringUnsafe(discount_pct)) ||
			BigDecimal.isGreaterThan(
				BigDecimal.fromStringUnsafe(discount_pct),
				BigDecimal.fromBigInt(100n)
			) ||
			BigDecimal.isNegative(BigDecimal.fromStringUnsafe(tax_rate)) ||
			BigDecimal.isGreaterThan(BigDecimal.fromStringUnsafe(tax_rate), BigDecimal.fromBigInt(100n))
		)
			return yield* ctx.refuse('errors.percentage');
		const details =
			input.print_values !== undefined ? input.print_values : (old?.print_values ?? null);
		if (details && !validPrintValues(details))
			return yield* ctx.refuse('errors.print_values_invalid', { field: 'print_values' });
		const print_values = details ? orderedPrintValues(details) : null;
		const floor = floorFor(
			order,
			groupOf(order.warehouse),
			{ product: product.id, quantity, unit },
			floors
		);
		const floor_net = floor ? floorNetInUnit(floor, unit) : null;
		if (floor && floor_net === null) return yield* ctx.refuse('errors.unit_mismatch');
		if (
			refuseBelow &&
			order.direction === 'sales' &&
			(floor_net === null ||
				quoteBelowFloor({ unit_price, discount_pct, tax_rate, floor_net }, order.tax_inclusive))
		)
			return yield* ctx.refuse(floor_net === null ? 'errors.floor_missing' : 'errors.floor_below', {
				field: 'unit_price'
			});
		const amounts = price(order, { quantity, unit_price, discount_pct, tax_rate });
		const money = (amount: BigDecimal.BigDecimal) =>
			new Intl.NumberFormat('en', {
				useGrouping: false,
				minimumFractionDigits: amount.scale,
				maximumFractionDigits: amount.scale
			}).format(numeric(BigDecimal.format(amount)));
		out.push({
			source_entry_id,
			quantity,
			unit_price,
			discount_pct,
			tax_rate,
			...(input.print_values !== undefined ? { print_values } : {}),
			product_code: changedProduct
				? product.external_code
				: (old?.product_code ?? product.external_code),
			product_name: changedProduct ? product.name : (old?.product_name ?? product.name),
			product_spec: changedProduct ? product.spec : old ? old.product_spec : product.spec,
			unit,
			currency: amounts.currency,
			...(held ?? {
				net: money(amounts.net),
				tax: money(amounts.tax),
				total: money(amounts.total)
			}),
			floor_net,
			floor_on: floor?.effective_on ?? null
		});
	}
	return { rows: out, orderById, groupById, groupByOrderSeq, windowDays };
});

export default model('order_lines', {
	description: 'models.order_lines.description',
	record_label: "record.order.number + ' · ' + record.product_name",
	fields: {
		order: { kind: 'ref', to: 'orders', inverse: 'lines', owned: true },
		group: {
			kind: 'ref',
			to: 'order_groups',
			inverse: 'lines',
			optional: true,
			on_delete: 'restrict'
		},
		batch_sequence: { kind: 'int', min: 1, optional: true, hidden: true },
		line_key: { kind: 'text', optional: true, hidden: true },
		product: { kind: 'ref', to: 'products' },
		source_entry_id: { kind: 'text', optional: true, hidden: true },
		product_code: {
			kind: 'text'
		},
		product_name: {
			kind: 'text'
		},
		product_spec: { kind: 'text', optional: true },
		print_values: printValueKind,
		unit: {
			kind: 'text'
		},
		currency: {
			kind: 'currency'
		},
		quantity: {
			kind: 'decimal',
			scale: 3,
			min: 0
		},
		shipped_quantity: {
			kind: 'decimal',
			scale: 3,
			optional: true
		},
		// A draft or an older mirror may have no reported quantity. Leave its balance
		// unknown until the feed reports it. A closed line has nothing left to deliver.
		remaining_quantity: {
			kind: 'decimal',
			scale: 3,
			computed:
				'coalesce(line_closed, false) || quantity <= shipped_quantity ? 0 : quantity - shipped_quantity'
		},
		// Non-null open demand/supply balance for all drafts and linked orders (0 when closed or over-shipped).
		open_qty: {
			kind: 'decimal',
			scale: 3,
			computed:
				'coalesce(line_closed, false) || quantity <= coalesce(shipped_quantity, 0) ? 0 : quantity - coalesce(shipped_quantity, 0)'
		},
		line_closed: {
			kind: 'bool',
			optional: true
		},
		reserved: {
			kind: 'bool',
			default: false
		},
		// Deferred reservation intent set on Sales Rep SO creation until Manager approval commits it.
		reserve_on_approve: {
			kind: 'bool',
			default: false,
			hidden: true
		},
		unit_price: {
			kind: 'money',
			currency: 'currency',
			scale: 4
		},
		discount_pct: {
			kind: 'decimal',
			scale: 2,
			default: 0,
			min: 0,
			max: 100
		},
		tax_rate: {
			kind: 'decimal',
			scale: 2,
			min: 0,
			max: 100
		},
		packaging: {
			kind: 'ref',
			to: 'packagings',
			optional: true,
			where: { active: { eq: true } }
		},
		// the purchase order that supplies a sales line (采购订单号)
		purchase_order_no: { kind: 'text', optional: true },
		net: {
			kind: 'money',
			currency: 'currency'
		},
		tax: {
			kind: 'money',
			currency: 'currency'
		},
		total: {
			kind: 'money',
			currency: 'currency'
		},
		floor_net: {
			kind: 'money',
			currency: 'currency',
			scale: 8,
			optional: true
		},
		floor_on: {
			kind: 'date',
			optional: true
		}
	},
	outputs: {
		default: {
			fields: 'all',
			product: { fields: ['name', 'external_code'] },
			order: {
				fields: [
					'number',
					'ledger',
					'direction',
					'currency',
					'owner',
					'linked',
					'warehouse',
					'archived',
					'kingdee',
					'estimated_delivery_date',
					'trade'
				]
			},
			group: { fields: ['sequence', 'label', 'estimated_delivery_date'] }
		},
		schedule: {
			fields: [
				'order',
				'group',
				'product',
				'product_code',
				'product_name',
				'unit',
				'quantity',
				'shipped_quantity',
				'line_closed',
				'open_qty',
				'reserved'
			],
			order: {
				fields: [
					'number',
					'direction',
					'ledger',
					'warehouse',
					'linked',
					'archived',
					'active',
					'owner',
					'owner_name',
					'ordered_on',
					'estimated_delivery_date'
				]
			},
			group: { fields: ['sequence', 'label', 'estimated_delivery_date'] }
		},
		logistics: {
			fields: logisticsLine,
			product: { fields: ['name', 'external_code'] },
			order: { fields: ['number', 'ledger', 'direction'] },
			group: { fields: ['sequence', 'label', 'estimated_delivery_date'] }
		}
	},
	constraints: {
		unit_price_nonnegative: {
			check: {
				unit_price: {
					gte: '0'
				}
			}
		},
		natural_key: { unique: ['order', 'line_key'], import_key: true }
	},
	indexes: {
		search: { text: ['product', 'product_code'] },
		by_product: { on: ['product'] },
		by_balance: { on: ['remaining_quantity', 'order'] },
		by_reserved_product: { on: ['reserved', 'product'] }
	},
	// a line created through its order's `'orders.lines'` layer runs this after the order's own `create.transform`
	create: {
		fields: [
			'order',
			'group',
			'batch_sequence',
			'line_key',
			'product',
			...cells,
			...notes,
			'shipped_quantity',
			'line_closed',
			'reserved',
			'reserve_on_approve',
			'print_values',
			'source_entry_id',
			...derived
		],
		filled: { fields: ['unit_price', 'tax_rate', ...derived] },
		transform: function* (changes, ctx) {
			if (ctx.approving) return changes.map(({ set }) => set);
			const isSync = ctx.actor.kind === 'system' && 'sync' in ctx.actor.by;
			if (
				ctx.actor.kind !== 'system' &&
				changes.some(
					({ set }) =>
						set.shipped_quantity != null ||
						set.line_closed != null ||
						set.reserve_on_approve !== undefined
				)
			)
				return yield* ctx.refuse('errors.evidence_sealed');
			const {
				rows: computed,
				orderById,
				groupById,
				groupByOrderSeq,
				windowDays
			} = yield* priced(
				ctx,
				changes.map(({ after: row }) => ({
					order: row.order,
					group: row.group ?? null,
					batch_sequence: row.batch_sequence ?? null,
					product: row.product,
					cells: row,
					before: null,
					held: heldBy(ctx, row),
					...(row.source_entry_id !== undefined ? { source_entry_id: row.source_entry_id } : {})
				}))
			);

			const routedForApproval =
				!ctx.admin && ctx.actor.kind === 'member' && !ctx.policies.includes('manager');
			const candidates: ReservationCandidate[] = [];
			const out = [];

			for (let i = 0; i < changes.length; i++) {
				const change = changes[i];
				const derivedRow = computed[i];
				if (!change || !derivedRow) continue;
				const { set, after } = change;
				const order = orderById.get(after.order);
				if (!order) return yield* ctx.refuse('errors.order_archived', { row: i });
				const resolvedGroup = after.group
					? groupById.get(after.group)
					: after.batch_sequence != null
						? groupByOrderSeq.get(`${after.order}:${after.batch_sequence}`)
						: undefined;
				const deliveryDate = resolvedGroup?.estimated_delivery_date ?? deliveryOn(order) ?? null;
				const openQty = computeOpenQty({
					quantity: derivedRow.quantity,
					shipped_quantity: after.shipped_quantity ?? null,
					line_closed: after.line_closed ?? false
				});
				const active = isOrderActive(order);
				let reserved = Boolean(set.reserved ?? false);
				let reserve_on_approve = false;

				if (order.direction === 'purchasing' || !active || !BigDecimal.isPositive(openQty)) {
					reserved = false;
					reserve_on_approve = false;
				} else if (isSync) {
					if (
						reserved &&
						(!order.warehouse ||
							!deliveryDate ||
							!isWithinReservationWindow(deliveryDate, ctx.today, windowDays))
					) {
						reserved = false;
					}
				} else if (reserved) {
					if (!order.warehouse)
						return yield* ctx.refuse('errors.warehouse_required_to_reserve', { row: i });
					if (!deliveryDate || !isWithinReservationWindow(deliveryDate, ctx.today, windowDays))
						return yield* ctx.refuse('errors.outside_reservation_window', { row: i });
					if (routedForApproval) {
						// Sales Rep SO creates wait for Manager approval before committing stock.
						reserved = false;
						reserve_on_approve = true;
					}
				}

				if (!isSync && reserved) {
					candidates.push({
						lineId: after.id,
						orderId: after.order,
						ledger: order.ledger,
						direction: order.direction,
						active,
						warehouseId: order.warehouse,
						product: after.product,
						unit: derivedRow.unit,
						deliveryDate,
						beforeReserved: false,
						beforeOpenQty: BigDecimal.fromBigInt(0n),
						afterReserved: true,
						afterOpenQty: openQty,
						rowIndex: i
					});
				}

				out.push({
					...set,
					...(resolvedGroup && !after.group ? { group: resolvedGroup.id } : {}),
					...(!isSync && set.batch_sequence !== undefined ? { batch_sequence: null } : {}),
					line_key: set.line_key ?? crypto.randomUUID(),
					...derivedRow,
					...(!isSync || set.reserved !== undefined || reserved ? { reserved } : {}),
					...(!isSync && reserve_on_approve ? { reserve_on_approve } : {})
				});
			}

			if (candidates.length > 0) {
				yield* validateReservationBatch(ctx, candidates, { asOfAct: true });
			}
			return out;
		}
	},
	update: {
		fields: [
			'group',
			'product',
			...cells,
			...notes,
			'shipped_quantity',
			'line_closed',
			'reserved',
			'reserve_on_approve',
			'print_values',
			'source_entry_id',
			...derived
		],
		transform: function* (changes, ctx) {
			if (ctx.approving) return changes.map(({ set }) => set);
			const isSync = ctx.actor.kind === 'system' && 'sync' in ctx.actor.by;
			const routedForApproval =
				!ctx.admin && ctx.actor.kind === 'member' && !ctx.policies.includes('manager');

			// Fast path: pure `reserved` boolean toggle executes directly without re-running price/floor checks.
			if (pureReserveUpdate(changes)) {
				const orderIds = [...new Set(changes.map(({ before }) => before.order))];
				const groupIds = [
					...new Set(changes.flatMap(({ before }) => (before.group ? [before.group] : [])))
				];
				const { orders, order_groups } = yield* ctx.query({
					orders: {
						where: { id: { in: orderIds } },
						fields: [
							'archived',
							'linked',
							'kingdee',
							'ledger',
							'direction',
							'warehouse',
							'estimated_delivery_date',
							'trade'
						],
						as_of: 'act',
						limit: Math.max(1, orderIds.length)
					},
					order_groups: {
						where: { id: { in: groupIds } },
						fields: ['order', 'estimated_delivery_date'],
						as_of: 'act',
						limit: Math.max(1, groupIds.length)
					}
				});
				const orderById = new Map(orders.rows.map((o) => [o.id, o]));
				const groupById = new Map(order_groups.rows.map((g) => [g.id, g]));
				const candidates: ReservationCandidate[] = [];
				const out = [];

				for (let i = 0; i < changes.length; i++) {
					const change = changes[i];
					if (!change) continue;
					const { before, set } = change;
					const order = orderById.get(before.order);
					if (!order || order.archived)
						return yield* ctx.refuse('errors.order_archived', { row: i });
					if (ctx.actor.kind !== 'system' && set.reserved === true && kingdeeEnded(order))
						return yield* ctx.refuse('errors.kingdee_ended', { row: i });
					if (set.reserved === true && order.direction === 'purchasing')
						return yield* ctx.refuse('errors.po_cannot_reserve', { row: i });
					const group = before.group ? groupById.get(before.group) : undefined;
					const deliveryDate = group?.estimated_delivery_date ?? deliveryOn(order) ?? null;
					const openQty = computeOpenQty(before);
					const active = isOrderActive(order);
					const nextReserved =
						Boolean(set.reserved) &&
						order.direction === 'sales' &&
						active &&
						BigDecimal.isPositive(openQty);
					if (
						set.reserved === true &&
						!BigDecimal.isPositive(openQty) &&
						ctx.actor.kind !== 'system'
					)
						return yield* ctx.refuse('errors.line_closed_cannot_reserve', { row: i });
					candidates.push({
						lineId: before.id,
						orderId: before.order,
						ledger: order.ledger,
						direction: order.direction,
						active,
						warehouseId: order.warehouse,
						product: before.product,
						unit: before.unit,
						deliveryDate,
						beforeReserved: before.reserved,
						beforeOpenQty: openQty,
						afterReserved: nextReserved,
						afterOpenQty: openQty,
						rowIndex: i
					});
					out.push({
						reserved: nextReserved,
						...(!isSync && before.reserve_on_approve ? { reserve_on_approve: false } : {})
					});
				}

				if (!isSync) {
					yield* validateReservationBatch(ctx, candidates, { asOfAct: true });
				}
				return out;
			}

			if (
				changes.some(
					({ before, set }) => set.product !== undefined && set.product !== before.product
				) &&
				ctx.actor.kind !== 'system'
			)
				return yield* ctx.refuse('errors.line_basis_locked', { field: 'product' });
			// what Kingdee shipped or closed is Kingdee's to say
			if (
				ctx.actor.kind !== 'system' &&
				changes.some(
					({ before, set }) =>
						(set.shipped_quantity !== undefined &&
							set.shipped_quantity !== before.shipped_quantity) ||
						(set.line_closed !== undefined && set.line_closed !== before.line_closed) ||
						(set.reserve_on_approve !== undefined &&
							set.reserve_on_approve !== before.reserve_on_approve)
				)
			)
				return yield* ctx.refuse('errors.evidence_sealed');

			// Seal provisional approval rollback hole: approval-gated edits on a reserved line require unreserving first.
			if (routedForApproval) {
				const lockedRow = changes.findIndex(({ before }) => before.reserved === true);
				if (lockedRow >= 0)
					return yield* ctx.refuse('errors.unreserve_before_edit', { row: lockedRow });
			}

			const {
				rows: computed,
				orderById,
				groupById,
				windowDays
			} = yield* priced(
				ctx,
				changes.map(({ before, set }) => ({
					order: before.order,
					group: set.group !== undefined ? set.group : before.group,
					product: set.product ?? before.product,
					cells: set,
					before,
					held: heldBy(ctx, set),
					...(set.source_entry_id !== undefined ? { source_entry_id: set.source_entry_id } : {})
				}))
			);

			const candidates: ReservationCandidate[] = [];
			const out = [];

			for (let i = 0; i < changes.length; i++) {
				const change = changes[i];
				const derivedRow = computed[i];
				if (!change || !derivedRow) continue;
				const { before, set, after } = change;
				const order = orderById.get(before.order);
				if (!order) return yield* ctx.refuse('errors.order_archived', { row: i });
				const nextGroupId = set.group !== undefined ? set.group : before.group;
				const group = nextGroupId ? groupById.get(nextGroupId) : undefined;
				const deliveryDate = group?.estimated_delivery_date ?? deliveryOn(order) ?? null;
				const beforeOpen = computeOpenQty(before);
				const afterOpen = computeOpenQty({
					quantity: derivedRow.quantity,
					shipped_quantity: after.shipped_quantity ?? null,
					line_closed: after.line_closed ?? false
				});
				const active = isOrderActive(order);
				let nextReserved = set.reserved !== undefined ? Boolean(set.reserved) : before.reserved;
				let nextReserveOnApprove =
					set.reserve_on_approve !== undefined
						? Boolean(set.reserve_on_approve)
						: before.reserve_on_approve;

				if (order.direction === 'purchasing' || !active || !BigDecimal.isPositive(afterOpen)) {
					nextReserved = false;
					nextReserveOnApprove = false;
				} else if (isSync) {
					if (
						nextReserved &&
						(!order.warehouse ||
							!deliveryDate ||
							!isWithinReservationWindow(deliveryDate, ctx.today, windowDays))
					) {
						nextReserved = false;
					}
				} else if (nextReserved) {
					if (!deliveryDate || !isWithinReservationWindow(deliveryDate, ctx.today, windowDays)) {
						if (set.reserved === true) {
							return yield* ctx.refuse('errors.outside_reservation_window', { row: i });
						}
						// Direct manager moving a line into a >7d group auto-clears reservation.
						nextReserved = false;
					}
				}

				if (!isSync && nextReserved) {
					candidates.push({
						lineId: before.id,
						orderId: before.order,
						ledger: order.ledger,
						direction: order.direction,
						active,
						warehouseId: order.warehouse,
						product: set.product ?? before.product,
						unit: derivedRow.unit,
						deliveryDate,
						beforeReserved: before.reserved,
						beforeOpenQty: beforeOpen,
						afterReserved: nextReserved,
						afterOpenQty: afterOpen,
						rowIndex: i
					});
				}

				out.push({
					...set,
					...derivedRow,
					...(!isSync || set.reserved !== undefined || nextReserved !== before.reserved
						? { reserved: nextReserved }
						: {}),
					...(!isSync && nextReserveOnApprove !== before.reserve_on_approve
						? { reserve_on_approve: nextReserveOnApprove }
						: {})
				});
			}

			if (candidates.length > 0) {
				yield* validateReservationBatch(ctx, candidates, { asOfAct: true });
			}
			return out;
		},
		effect: function* (changes, ctx) {
			if (ctx.event.kind !== 'write') return;
			// Critical Safety Net: detect new positive `shipped_quantity` increments arriving on UNRESERVED sales lines.
			const violations = changes.filter(({ before, after }) => {
				if (before.reserved || after.reserved) return false;
				const prev = BigDecimal.fromStringUnsafe(before.shipped_quantity ?? '0');
				const next = BigDecimal.fromStringUnsafe(after.shipped_quantity ?? '0');
				return BigDecimal.isGreaterThan(next, prev);
			});
			if (violations.length === 0) return;
			const orderIds = [...new Set(violations.map(({ after }) => after.order))];
			const { orders } = yield* ctx.query({
				orders: {
					where: { id: { in: orderIds } },
					fields: ['number', 'direction', 'owner', 'party_name'],
					limit: Math.max(1, orderIds.length)
				}
			});
			const orderById = new Map(orders.rows.map((o) => [o.id, o]));
			const notices = violations.flatMap(({ before, after }) => {
				const order = orderById.get(after.order);
				if (!order || order.direction !== 'sales') return [];
				const delta = BigDecimal.subtract(
					BigDecimal.fromStringUnsafe(after.shipped_quantity ?? '0'),
					BigDecimal.fromStringUnsafe(before.shipped_quantity ?? '0')
				);
				return [
					{
						to: [
							{ user: order.owner },
							{ policy: 'manager' as const },
							{ policy: 'logistics' as const }
						],
						title: msg('notifications.stock.unreserved_do_title', {
							number: order.number,
							product: after.product_name
						}),
						description: msg('notifications.stock.unreserved_do_body', {
							number: order.number,
							product: after.product_name,
							delta: formatQty(delta),
							unit: after.unit
						}),
						link: { model: 'orders' as const, id: order.id },
						once: `critical:unreserved_do:${after.id}:${after.shipped_quantity}`
					}
				];
			});
			if (notices.length > 0) yield* ctx.notify(notices);
		}
	},
	delete: {
		transform: function* (changes, ctx) {
			const routedForApproval =
				!ctx.admin && ctx.actor.kind === 'member' && !ctx.policies.includes('manager');
			if (routedForApproval && changes.some(({ before }) => before.reserved === true)) {
				return yield* ctx.refuse('errors.unreserve_before_edit');
			}
			yield* lineDeletes(
				changes.map(({ before }) => before),
				ctx
			);
		}
	}
});
