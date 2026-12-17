import { BigDecimal, DateTime, Effect, Option, Schema } from 'effect';
import {
	PlainDate,
	type Id,
	type PlainDate as FuselagePlainDate,
	type Row,
	type WriteCtx
} from '@norbital-ai/fuselage';
import { feeds } from '../integration/kingdee/connection-status.js';
import { numeric, unitRatio } from './commercial.js';
import { displayUnit, qtyToDisplay } from './unit-display.js';

export const DEFAULT_STOCK_FRESH_MINUTES = 30;

const ZERO = BigDecimal.fromBigInt(0n);

/** Canonical stock pool region key: shared regional group code when present, else standalone warehouse id. */
export function regionKeyOf(
	warehouse: { readonly id: string; readonly group_code?: string | null } | null | undefined
): string | null {
	if (!warehouse) return null;
	const code = warehouse.group_code?.trim();
	return code ? `group:${code}` : `warehouse:${warehouse.id}`;
}

/** Human-readable display label for a canonical `regionKeyOf` value. */
export function regionLabelOf(
	regionKey: string | null,
	warehouses: readonly {
		readonly id: string;
		readonly name: string;
		readonly group_code?: string | null;
		readonly group_name?: string | null;
	}[]
): string | null {
	if (!regionKey) return null;
	if (regionKey.startsWith('group:')) {
		const code = regionKey.slice('group:'.length);
		const named = warehouses.find((w) => w.group_code?.trim() === code && w.group_name?.trim());
		return named?.group_name?.trim() ?? code;
	}
	if (regionKey.startsWith('warehouse:')) {
		const id = regionKey.slice('warehouse:'.length);
		return warehouses.find((w) => w.id === id)?.name ?? id;
	}
	return regionKey;
}

/** Pure calendar day addition on ISO `YYYY-MM-DD` dates without local timezone drift. */
export function addDays(date: FuselagePlainDate, days: number): FuselagePlainDate {
	const dt = DateTime.makeUnsafe(date);
	return PlainDate.unsafe(DateTime.formatIsoDateUtc(DateTime.add(dt, { days })));
}

/** The last day of the two that decide what can still be promised: today and tomorrow. */
export const windowEnd = (today: FuselagePlainDate) => addDays(today, 1);
export const inWindow = (date: FuselagePlainDate, today: FuselagePlainDate) =>
	date >= today && date <= windowEnd(today);

export const normalizeUnit = (unit: string | null | undefined): string | null =>
	unit?.normalize('NFKC').trim().toLowerCase() || null;

/** Converts `qty` expressed in `fromUnit` into `toUnit` (exact SI mass conversion or identical unit), or `null` if incompatible. */
export function toBaseQty(
	qty: string | BigDecimal.BigDecimal,
	fromUnit: string | null | undefined,
	toUnit: string | null | undefined
): BigDecimal.BigDecimal | null {
	const from = fromUnit?.normalize('NFKC').trim();
	const to = toUnit?.normalize('NFKC').trim();
	if (!from || !to) return null;
	const ratio = unitRatio(from, to);
	if (ratio === null) return null;
	const value = typeof qty === 'string' ? BigDecimal.fromString(qty.trim()) : Option.some(qty);
	if (Option.isNone(value)) return null;
	if (BigDecimal.equals(ratio, BigDecimal.fromBigInt(1n))) return value.value;
	return BigDecimal.scale(
		BigDecimal.round(BigDecimal.multiply(value.value, ratio), { scale: 6 }),
		6
	);
}

/** Open remaining quantity of an order line: `0` when closed or over-shipped, else `quantity - coalesce(shipped, 0)`. */
export function computeOpenQty(line: {
	readonly quantity: string;
	readonly shipped_quantity?: string | null;
	readonly line_closed?: boolean | null;
}): BigDecimal.BigDecimal {
	if (line.line_closed === true) return ZERO;
	const qty = BigDecimal.fromString(line.quantity.trim());
	if (Option.isNone(qty)) return ZERO;
	const shipped =
		line.shipped_quantity != null && line.shipped_quantity.trim() !== ''
			? Option.getOrElse(BigDecimal.fromString(line.shipped_quantity.trim()), () => ZERO)
			: ZERO;
	const diff = BigDecimal.subtract(qty.value, shipped);
	return BigDecimal.isLessThanOrEqualTo(diff, ZERO) ? ZERO : diff;
}

/** Whether an order is operationally active (not archived, voided, or closed in Kingdee). */
export function isOrderActive(
	order:
		| {
				readonly archived?: boolean | null;
				readonly kingdee?: Row<'orders'>['kingdee'] | null;
		  }
		| null
		| undefined
): boolean {
	if (!order || order.archived) return false;
	if (order.kingdee?.status === 'void' || order.kingdee?.closed === true) return false;
	return true;
}

/** Formats a BigDecimal to plain decimal text without trailing noise. */
export function formatQty(value: BigDecimal.BigDecimal, maxScale = 3): string {
	const rounded =
		value.scale > maxScale
			? BigDecimal.scale(BigDecimal.round(value, { scale: maxScale }), maxScale)
			: value;
	return new Intl.NumberFormat('en', {
		useGrouping: false,
		minimumFractionDigits: 0,
		maximumFractionDigits: Math.max(0, rounded.scale)
	}).format(numeric(BigDecimal.format(rounded)));
}

/** Fixed-scale 3-decimal wire string for `decimal(scale: 3)` storage fields. */
export function fixedQty3(value: BigDecimal.BigDecimal): string {
	const scaled = BigDecimal.scale(BigDecimal.round(value, { scale: 3 }), 3);
	return new Intl.NumberFormat('en', {
		useGrouping: false,
		minimumFractionDigits: 3,
		maximumFractionDigits: 3
	}).format(numeric(BigDecimal.format(scaled)));
}

export const poolKey = (ledger: string, product: string, regionKey: string) =>
	JSON.stringify([ledger, product, regionKey]);

const StockRead = Schema.Struct({
	observed: Schema.Struct({ [feeds.stock]: Schema.String })
});
/** A ledger whose stock was read at least once: before that nothing is known of what is on hand, so nothing is refused. */
export const stockWasRead = (ledger: { readonly status: unknown } | undefined) =>
	ledger !== undefined && Schema.is(StockRead)(ledger.status);

/** One sales or purchase order line with goods still to move, on its batch's date. */
export type OpenLine = {
	readonly lineId: string;
	/** `null` for an order only Kingdee holds, which has no owner here either. */
	readonly orderId: Id<'orders'> | null;
	readonly orderNumber: string;
	readonly direction: 'sales' | 'purchasing';
	/** In Kingdee. Every sale counts, linked or not; a purchase counts once it is. */
	readonly linked: boolean;
	readonly ownerId: Id<'sys_user'> | null;
	readonly ownerName: string | null;
	readonly batchLabel: string;
	readonly date: FuselagePlainDate;
	readonly openQty: string;
	readonly unit: string;
	readonly createdAt: string;
	readonly warehouseId: string | null;
};
export type Movement = Omit<OpenLine, 'openQty' | 'unit'> & {
	/** In the stock's unit. */
	readonly quantity: BigDecimal.BigDecimal;
	/** Its date has passed with goods still to move: never counted, waiting for someone to clear it. */
	readonly late: boolean;
	/** What is left once this and everything before it has moved; a late line moves nothing. */
	readonly left: BigDecimal.BigDecimal | null;
};
/** One historical closing balance point from `stock_balance_history`. */
export type HistoryBalanceRow = {
	readonly region_key: string;
	readonly on_date: FuselagePlainDate;
	readonly closing_on_hand: string;
	readonly unit: string | null;
};
export type SupplyPoint = {
	readonly date: FuselagePlainDate;
	/** What was in stock at the end of a past day, and what is today. */
	readonly past: number | null;
	/** Everything due to customers from today up to this day. */
	readonly needed: number | null;
	/** Actual stock and every purchase due in from today up to this day. */
	readonly available: number | null;
};
/** The days ahead a purchase is sized for. */
export const BUY_DAYS = [1, 7, 14] as const;
export type Supply = {
	/** Every open line could be read in the stock's unit, and the stock itself is known. */
	readonly known: boolean;
	/** The stock itself is known, whatever the lines say. */
	readonly stocked: boolean;
	readonly actual: BigDecimal.BigDecimal;
	readonly salesInWindow: BigDecimal.BigDecimal;
	readonly purchasesInWindow: BigDecimal.BigDecimal;
	/** `actual - salesInWindow + purchasesInWindow`: what can still be promised. */
	readonly onHand: BigDecimal.BigDecimal;
	/**
	 * The first day on which more is needed than available, and the most it is short by up to the horizon. Today and
	 * tomorrow are judged together, as On hand is.
	 */
	readonly short: {
		readonly from: FuselagePlainDate;
		readonly by: BigDecimal.BigDecimal;
		readonly most: BigDecimal.BigDecimal;
	} | null;
	/** What has to be bought to cover every day up to tomorrow, and up to 7 and 14 days from today. */
	readonly toBuy: Readonly<Record<(typeof BUY_DAYS)[number], BigDecimal.BigDecimal>>;
	readonly lateSales: readonly Movement[];
	readonly latePurchases: readonly Movement[];
	/** What moves from today on, in date order. */
	readonly movements: readonly Movement[];
	readonly points: readonly SupplyPoint[];
};

/**
 * What is on hand of one product, and what the days ahead need of it. Everything looks forward from today: a line whose
 * date has passed is listed as late and counted nowhere.
 */
export function assessSupply(input: {
	readonly today: FuselagePlainDate;
	readonly horizonDays: number;
	readonly actual: BigDecimal.BigDecimal | null;
	readonly unit: string | null;
	readonly lines: readonly OpenLine[];
	/** Purchases not yet in Kingdee count too, to see what they would change. */
	readonly includeDraftPurchases?: boolean;
	readonly historyDays?: number;
	readonly historyRows?: readonly HistoryBalanceRow[];
}): Supply {
	const { today } = input;
	const actual = input.actual ?? ZERO;
	const stocked = input.actual !== null && input.unit !== null;
	let known = stocked;
	const all: Movement[] = [];
	for (const { openQty, unit, ...line } of input.lines) {
		if (line.direction === 'purchasing' && !line.linked && !input.includeDraftPurchases) continue;
		const quantity = input.unit ? toBaseQty(openQty, unit, input.unit) : null;
		if (quantity === null) {
			known = false;
			continue;
		}
		if (BigDecimal.isPositive(quantity))
			all.push({ ...line, quantity, late: line.date < today, left: null });
	}
	// what arrives on a day can go out that day
	all.sort(
		(a, b) =>
			a.date.localeCompare(b.date) ||
			a.direction.localeCompare(b.direction) ||
			a.createdAt.localeCompare(b.createdAt)
	);
	let left = actual;
	const movements = all.flatMap((line) => {
		if (line.late) return [];
		left =
			line.direction === 'sales'
				? BigDecimal.subtract(left, line.quantity)
				: BigDecimal.sum(left, line.quantity);
		return [{ ...line, left }];
	});
	const sum = (lines: readonly Movement[]) =>
		lines.reduce((total, line) => BigDecimal.sum(total, line.quantity), ZERO);
	const windowed = movements.filter((line) => inWindow(line.date, today));
	const salesInWindow = sum(windowed.filter((line) => line.direction === 'sales'));
	const purchasesInWindow = sum(windowed.filter((line) => line.direction === 'purchasing'));

	const shown = (value: BigDecimal.BigDecimal) => Number(formatQty(value));
	const points: SupplyPoint[] = known ? pastPoints(input) : [];
	const byDay = Map.groupBy(movements, (line) => line.date);
	let needed = ZERO;
	let available = actual;
	const onHand = BigDecimal.sum(BigDecimal.subtract(actual, salesInWindow), purchasesInWindow);
	const shortages: { readonly date: FuselagePlainDate; readonly by: BigDecimal.BigDecimal }[] = [];
	for (let offset = 0; known && offset <= input.horizonDays; offset += 1) {
		const date = addDays(today, offset);
		for (const line of byDay.get(date) ?? []) {
			if (line.direction === 'sales') needed = BigDecimal.sum(needed, line.quantity);
			else available = BigDecimal.sum(available, line.quantity);
		}
		const by = BigDecimal.subtract(needed, available);
		if (BigDecimal.isPositive(by) && (offset > 0 || BigDecimal.isNegative(onHand)))
			shortages.push({ date, by });
		points.push({
			date,
			past: offset === 0 ? shown(actual) : null,
			needed: shown(needed),
			available: shown(available)
		});
	}
	const most = (days: number) =>
		shortages
			.filter(({ date }) => date <= addDays(today, days))
			.reduce((largest, { by }) => BigDecimal.max(largest, by), ZERO);
	const [first] = shortages;
	return {
		known,
		stocked,
		actual,
		salesInWindow,
		purchasesInWindow,
		onHand,
		short: first ? { from: first.date, by: first.by, most: most(input.horizonDays) } : null,
		toBuy: { 1: most(1), 7: most(7), 14: most(14) },
		lateSales: all.filter((line) => line.late && line.direction === 'sales'),
		latePurchases: all.filter((line) => line.late && line.direction === 'purchasing'),
		movements,
		points
	};
}

/**
 * The closing stock of each past day asked for, all regions given together. A balance is recorded only when it changes,
 * so it carries forward; a day before the first record has none.
 */
function pastPoints(input: Parameters<typeof assessSupply>[0]): SupplyPoint[] {
	const { today, unit, historyDays = 0 } = input;
	const rows = (input.historyRows ?? [])
		.filter((row) => row.on_date < today)
		.sort((a, b) => a.on_date.localeCompare(b.on_date));
	const regions = [...Map.groupBy(rows, (row) => row.region_key).values()];
	return Array.from({ length: historyDays }, (_, index) => {
		const date = addDays(today, index - historyDays);
		let total: BigDecimal.BigDecimal | null = null;
		for (const balances of regions) {
			const last = balances.findLast((row) => row.on_date <= date);
			if (!last) continue;
			const closing = toBaseQty(last.closing_on_hand, last.unit ?? unit, unit);
			if (closing === null) return { date, past: null, needed: null, available: null };
			total = BigDecimal.sum(total ?? ZERO, closing);
		}
		return {
			date,
			past: total && Number(formatQty(total)),
			needed: null,
			available: null
		};
	});
}

/** The lines open in Kingdee whose order this workspace does not hold; one it holds counts from its own lines. */
export const kingdeeOnlyLines = (entries: Row<'source_stock_commitments'>['entries']) =>
	entries.flatMap(({ orders, direction, product_code, warehouse, unit }) =>
		(orders ?? []).flatMap(({ order_id, delivery_on, reference, quantity }) =>
			// a line without a date is due on no day
			order_id || !delivery_on
				? []
				: [
						{
							reference,
							quantity,
							product_code,
							warehouse: warehouse ?? null,
							unit: unit ?? null,
							direction: direction === 'out' ? ('sales' as const) : ('purchasing' as const),
							date: delivery_on
						}
					]
		)
	);

/** What is on hand of one product by warehouse region, and what in the window names no warehouse. */
export type Pools = {
	readonly regions: ReadonlyMap<string, BigDecimal.BigDecimal>;
	readonly unplacedPurchases: BigDecimal.BigDecimal;
	readonly unplacedSales: BigDecimal.BigDecimal;
};
/**
 * How much of a product is promised beyond what is on hand. Each region covers its own. A purchase that names no
 * warehouse covers a shortage anywhere, once; a sale that names none may take whatever is left anywhere.
 */
export function uncovered({ regions, unplacedPurchases, unplacedSales }: Pools) {
	const over = (value: BigDecimal.BigDecimal) => (BigDecimal.isPositive(value) ? value : ZERO);
	let short = ZERO;
	let spare = ZERO;
	for (const onHand of regions.values()) {
		if (BigDecimal.isNegative(onHand)) short = BigDecimal.subtract(short, onHand);
		else spare = BigDecimal.sum(spare, onHand);
	}
	const left = over(BigDecimal.subtract(unplacedPurchases, short));
	return BigDecimal.sum(
		over(BigDecimal.subtract(short, unplacedPurchases)),
		over(BigDecimal.subtract(unplacedSales, BigDecimal.sum(left, spare)))
	);
}

type StockCtx = Pick<WriteCtx<'order_lines'>, 'query' | 'today'>;
type Touched = {
	readonly product: Id<'products'>;
	/** The row of the calling batch a refusal points at. */
	readonly row: number;
};
export type OnHandRefusal = {
	readonly row: number;
	readonly values: {
		readonly product: string;
		readonly on_hand: string;
		readonly short: string;
		readonly unit: string;
	};
};

type WindowLine = {
	readonly product: Id<'products'>;
	readonly open: BigDecimal.BigDecimal;
	readonly unit: string | null;
	readonly direction: Row<'orders'>['direction'];
	readonly warehouse: string | null;
};
const orderBasis = ['direction', 'warehouse', 'linked', 'archived', 'kingdee'] as const;
/** A line's part of the window, or none: what its order still has to move, and a purchase only once it is in Kingdee. */
const windowLine = (
	line: Parameters<typeof computeOpenQty>[0] & Pick<WindowLine, 'product' | 'unit'>,
	order: Pick<Row<'orders'>, (typeof orderBasis)[number]> | null | undefined
): readonly WindowLine[] => {
	if (!order || !isOrderActive(order)) return [];
	if (order.direction === 'purchasing' && !order.linked) return [];
	const open = computeOpenQty(line);
	return BigDecimal.isPositive(open)
		? [
				{
					product: line.product,
					open,
					unit: line.unit,
					direction: order.direction,
					warehouse: order.warehouse
				}
			]
		: [];
};

/**
 * What a save may not do: promise more of a product for today and tomorrow than is on hand. It compares the window as
 * stored with the window as the whole save leaves it, so a save that lowers nothing, or that improves a shortage already
 * there, stands.
 */
export const checkOnHand = Effect.fnUntraced(function* (
	ctx: StockCtx,
	touched: readonly Touched[]
): Effect.fn.Return<OnHandRefusal | null, Effect.Error<ReturnType<StockCtx['query']>>> {
	const productIds = [...new Set(touched.map((line) => line.product))];
	if (productIds.length === 0) return null;
	const window = {
		estimated_delivery_date: { gte: ctx.today, lte: windowEnd(ctx.today) }
	} as const;
	const {
		order_lines: stored,
		order_groups: batches,
		products,
		stock_snapshots,
		warehouses,
		sys_integration,
		source_stock_commitments: kingdee
	} = yield* ctx.query({
		order_lines: {
			where: { product: { in: productIds }, group: { is: window } },
			fields: ['product', 'unit', 'quantity', 'shipped_quantity', 'line_closed'],
			order: { fields: orderBasis },
			limit: 10_000
		},
		order_groups: {
			where: window,
			fields: ['order', 'sequence'],
			limit: 10_000,
			as_of: 'act'
		},
		products: {
			where: { id: { in: productIds } },
			fields: ['source', 'external_code', 'name', 'unit'],
			limit: productIds.length
		},
		stock_snapshots: {
			where: { product: { in: productIds } },
			fields: ['product', 'source', 'warehouse', 'on_hand', 'unit'],
			limit: 10_000
		},
		warehouses: { fields: ['name', 'group_code', 'group_name'], limit: 10_000 },
		sys_integration: {
			where: { integration: { eq: 'kingdee' } },
			fields: ['status'],
			limit: 100
		},
		source_stock_commitments: { fields: ['source', 'entries'], limit: 100 }
	});
	const batchIds = batches.rows.map((batch) => batch.id);
	const { order_lines: saved, orders } = yield* ctx.query({
		order_lines: {
			where: {
				product: { in: productIds },
				// a line typed into a batch the same save adds names it by its number until it is stored
				or: [{ group: { in: batchIds } }, { batch_sequence: { is_null: false } }]
			},
			fields: [
				'order',
				'group',
				'batch_sequence',
				'product',
				'unit',
				'quantity',
				'shipped_quantity',
				'line_closed'
			],
			limit: 10_000,
			as_of: 'act'
		},
		orders: {
			where: { id: { in: [...new Set(batches.rows.map((batch) => batch.order))] } },
			fields: orderBasis,
			limit: 10_000,
			as_of: 'act'
		}
	});
	const inWindowById = new Set<string>(batchIds);
	const inWindowByNumber = new Set(batches.rows.map((batch) => `${batch.order}:${batch.sequence}`));
	const orderById = new Map(orders.rows.map((order) => [order.id, order]));
	const before = stored.rows.flatMap((line) => windowLine(line, line.order));
	const after = saved.rows.flatMap((line) =>
		(
			line.batch_sequence == null
				? line.group !== null && inWindowById.has(line.group)
				: inWindowByNumber.has(`${line.order}:${line.batch_sequence}`)
		)
			? windowLine(line, orderById.get(line.order))
			: []
	);
	const regionOf = new Map<string, string | null>(
		warehouses.rows.map((row) => [row.id, regionKeyOf(row)])
	);
	const ledgers = new Map(sys_integration.rows.map((row) => [row.id, row]));
	for (const product of products.rows) {
		if (!stockWasRead(ledgers.get(product.source))) continue;
		const lots = stock_snapshots.rows.filter(
			(lot) => lot.product === product.id && lot.source === product.source
		);
		const unit = lots[0]?.unit ?? product.unit;
		if (!unit) continue;
		const elsewhere = kingdee.rows
			.filter((snapshot) => snapshot.source === product.source)
			.flatMap((snapshot) => kingdeeOnlyLines(snapshot.entries))
			.filter(
				(line) => line.product_code === product.external_code && inWindow(line.date, ctx.today)
			)
			.map((line) => ({
				...line,
				product: product.id,
				open: BigDecimal.fromStringUnsafe(line.quantity)
			}));
		const pools = (lines: readonly WindowLine[]): Pools | null => {
			const regions = new Map<string, BigDecimal.BigDecimal>();
			let unplacedPurchases = ZERO;
			let unplacedSales = ZERO;
			for (const lot of lots) {
				const quantity = toBaseQty(lot.on_hand, lot.unit ?? unit, unit);
				const region = regionOf.get(lot.warehouse);
				if (quantity === null) return null;
				if (region) regions.set(region, BigDecimal.sum(regions.get(region) ?? ZERO, quantity));
			}
			for (const line of [...lines, ...elsewhere]) {
				if (line.product !== product.id) continue;
				const quantity = toBaseQty(line.open, line.unit ?? product.unit, unit);
				if (quantity === null) return null;
				const region = line.warehouse ? regionOf.get(line.warehouse) : undefined;
				const purchase = line.direction === 'purchasing';
				if (region)
					regions.set(
						region,
						BigDecimal.sum(
							regions.get(region) ?? ZERO,
							purchase ? quantity : BigDecimal.negate(quantity)
						)
					);
				else if (purchase) unplacedPurchases = BigDecimal.sum(unplacedPurchases, quantity);
				else unplacedSales = BigDecimal.sum(unplacedSales, quantity);
			}
			return { regions, unplacedPurchases, unplacedSales };
		};
		const was = pools(before);
		const now = pools(after);
		// units that do not convert leave nothing to compare
		if (was === null || now === null) continue;
		const short = uncovered(now);
		if (!BigDecimal.isGreaterThan(short, uncovered(was))) continue;
		// the region this save left shortest names the refusal; an order without one is short everywhere
		const shortest = [...now.regions]
			.filter(([, onHand]) => BigDecimal.isNegative(onHand))
			.sort(([, a], [, b]) => (BigDecimal.isLessThan(a, b) ? -1 : 1))[0]?.[0];
		const there = shortest
			? (was.regions.get(shortest) ?? ZERO)
			: [...was.regions.values()].reduce((total, onHand) => BigDecimal.sum(total, onHand), ZERO);
		const shown = (value: BigDecimal.BigDecimal) => {
			const text = formatQty(value);
			return qtyToDisplay(text, unit) ?? text;
		};
		return {
			row: touched.find((line) => line.product === product.id)?.row ?? 0,
			values: {
				product: shortest
					? `${product.name} · ${regionLabelOf(shortest, warehouses.rows) ?? shortest}`
					: product.name,
				on_hand: shown(there),
				short: shown(short),
				unit: displayUnit(unit, 'en') || unit
			}
		};
	}
	return null;
});
