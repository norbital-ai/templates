import type { Id, PlainDate, ReadAnswer } from '@norbital-ai/fuselage';
import { BigDecimal, Duration } from 'effect';
import { confirmedAt, feeds } from '../integration/kingdee/connection-status.js';
import { firstOfMonth } from './period.js';
import {
	datedAhead,
	firstShort,
	project,
	type DatedAhead,
	type OpenLine,
	type Projection
} from './projection.js';
import {
	DEFAULT_STOCK_FRESH_MINUTES,
	formatQty,
	normalizeUnit,
	regionKeyOf,
	regionLabelOf,
	toBaseQty
} from './quantities.js';

/** Every open sales and purchase line as it is stored, what still waits for approval included. */
export const openLinesRead = {
	output: 'schedule',
	where: {
		open_qty: { gt: '0' },
		order: { is: { active: { eq: true } } }
	},
	fields: ['order', 'group', 'product', 'unit', 'open_qty', 'reserved', 'created_at'],
	order: {
		fields: [
			'number',
			'direction',
			'ledger',
			'warehouse',
			'linked',
			'unaudited',
			'owner',
			'owner_name',
			'ordered_on',
			'estimated_delivery_date'
		]
	},
	group: { fields: ['sequence', 'estimated_delivery_date'] },
	limit: 10000
} as const;

/**
 * Stock by product and warehouse, and every open sales and purchase line as it stands approved: what waits for approval
 * moves nobody's figures (`Asked.request` adds one request to them). `stock_balance_history` is read only once a row is
 * opened.
 */
export const stockAvailabilityRead = {
	sys_integration: {
		where: { integration: { eq: 'kingdee' } },
		fields: ['name', 'active', 'status']
	},
	products: {
		fields: ['source', 'external_code', 'source_number', 'name', 'unit'],
		limit: 10000
	},
	commercial_settings: {
		where: { code: { eq: 'default' } },
		fields: ['stock_fresh_minutes'],
		limit: 1
	},
	warehouses: { fields: ['source', 'name', 'group_code', 'group_name', 'active'], limit: 10000 },
	stock_snapshots: {
		aggregate: { by: ['source', 'product', 'warehouse', 'unit'], sum: ['on_hand'] },
		limit: 10000
	},
	order_lines: { ...openLinesRead, as_of: 'approved' },
	source_stock_commitments: {
		fields: ['source', 'observed_at', 'entries'],
		source: { fields: ['name'] },
		limit: 1000
	}
} as const;

export const logisticsStockAvailabilityRead = {
	...stockAvailabilityRead,
	products: { ...stockAvailabilityRead.products, output: 'logistics' },
	commercial_settings: { ...stockAvailabilityRead.commercial_settings, output: 'logistics' },
	stock_snapshots: { ...stockAvailabilityRead.stock_snapshots, output: 'logistics' }
} as const;

/**
 * The days recorded from today on, which only a document dated ahead has (`stock-days.ts`): a page that shows the balance
 * of a day reads them with the rest.
 */
export const daysAheadRead = (today: PlainDate) =>
	({
		stock_balance_history: {
			where: { on_date: { gte: today } },
			fields: ['source', 'product', 'region_key', 'on_date', 'closing_on_hand', 'unit'],
			limit: 10_000
		}
	}) as const;
/**
 * The days recorded from the day `from`'s month opens up to `until`: all that any day between them is read from
 * (`closingOn`), of every product or of one. It costs those months, however many years of days are kept.
 */
export const pastDaysRead = (
	from: PlainDate,
	until: PlainDate,
	of?: { readonly source: Id<'sys_integration'>; readonly product: Id<'products'> }
) =>
	({
		stock_balance_history: {
			where: {
				...(of ? { source: { eq: of.source }, product: { eq: of.product } } : {}),
				on_date: { gte: firstOfMonth(from), lt: until }
			},
			fields: ['product', 'region_key', 'on_date', 'closing_on_hand', 'unit'],
			limit: 10_000
		}
	}) as const;
export type StockAvailabilityAnswer = ReadAnswer<typeof logisticsStockAvailabilityRead> &
	Partial<ReadAnswer<ReturnType<typeof daysAheadRead>>>;
type Product = StockAvailabilityAnswer['products']['rows'][number];
/** An open line, as it is approved or as a request would leave it. */
export type StoredLine = StockAvailabilityAnswer['order_lines']['rows'][number];

/**
 * Every open line in sums alone (`flow`), as approved: how much of a product goes which way, on which day, from which warehouse,
 * of an order dated when and placed when. It is all the stock pages are told of the lines whose orders the reader may
 * not read, and it holds the reader's own too, which `stockParts` takes back out: so whoever reads it counts everything
 * once and names only what they may.
 */
export const othersRead = {
	order_lines: {
		output: 'flow' as const,
		as_of: 'approved',
		where: { open_qty: { gt: '0' }, order: { is: { active: { eq: true } } } },
		aggregate: {
			by: [
				'product',
				'unit',
				'created_at',
				'order.direction',
				'order.warehouse',
				'order.linked',
				'order.unaudited',
				'order.ordered_on',
				'order.estimated_delivery_date',
				'group.estimated_delivery_date'
			],
			sum: ['open_qty', 'reserved']
		},
		limit: 10_000
	}
} as const;
export type OthersRow = ReadAnswer<typeof othersRead>['order_lines']['rows'][number];

const ZERO = BigDecimal.fromBigInt(0n);

/** An order open in Kingdee for a product not known here: it is listed, never dropped. */
export type Unplaced = { readonly reference: string; readonly product: string };
/** A product's stock by region and its open lines over all regions, in one unit. */
export type ProductParts = {
	readonly product: Product;
	/** `null` where the lots do not share a unit, or none is known. */
	readonly unit: string | null;
	/** `null` before the ledger's first stock read, without a unit, or where a lot cannot be read in it. */
	readonly stock: ReadonlyMap<string | null, BigDecimal.BigDecimal> | null;
	readonly lines: readonly OpenLine[];
	/** What audited documents dated after today have moved of the stock already. */
	readonly dated_ahead: readonly DatedAhead[];
	readonly stock_as_of: string | null;
	/** When its ledger's passed days were last asked for: the day before that one is known (`knownThrough`). */
	readonly days_read_at: string | null;
};
export type StockParts = {
	readonly products: readonly ProductParts[];
	readonly unplaced: readonly Unplaced[];
	/** The region a warehouse belongs to; `null` for none, or for one this workspace does not know. */
	readonly regionOf: (warehouse: string | null | undefined) => string | null;
	readonly regionLabel: (regionKey: string | null) => string | null;
};

/** Which products are asked about, where it is not every one that is held, needed or coming. */
export type Asked = {
	/** These alone, each from its own rows: the products an order is about. */
	readonly only?: ReadonlySet<Id<'products'>> | undefined;
	/** These as well, though nothing of them may be left: the products that past days were about. */
	readonly also?: ReadonlySet<Id<'products'>> | undefined;
	/** Every open line in sums (`othersRead`), where the reader may not read them all: the rest count as others'. */
	readonly others?: readonly OthersRow[] | undefined;
	/**
	 * One request over the approved figures: the open lines it would leave (`openLinesRead`), in place of the approved ones
	 * it is about. For its writer and its approver alone.
	 */
	readonly request?:
		| {
				readonly about: (line: StoredLine) => boolean;
				readonly leaves: readonly StoredLine[];
		  }
		| undefined;
};
/** What the page, a reservation and the daily checks all start from: every product that is held, needed or coming. */
export function stockParts(
	answer: StockAvailabilityAnswer,
	{ only, also, others = [], request }: Asked = {}
): StockParts {
	const ledgers = new Map(answer.sys_integration.rows.map((row) => [row.id, row]));
	const warehouses = answer.warehouses.rows;
	const regionOf = new Map<string, string | null>(warehouses.map((w) => [w.id, regionKeyOf(w)]));
	const regionFor = (warehouse: string | null | undefined) =>
		warehouse ? (regionOf.get(warehouse) ?? null) : null;

	const asked = only ? answer.products.rows.filter(({ id }) => only.has(id)) : answer.products.rows;
	const productsById = new Map(asked.map((p) => [p.id, p]));
	const productsByCode = new Map(
		asked.map((p) => [JSON.stringify([p.source, p.external_code]), p])
	);
	type Lot = {
		readonly region: string | null;
		readonly on_hand: string;
		readonly unit: string | null;
	};
	type Held = { readonly lots: Lot[]; readonly lines: OpenLine[] };
	const held = new Map<Product, Held>();
	const at = (product: Product) => {
		const found = held.get(product) ?? { lots: [], lines: [] };
		held.set(product, found);
		return found;
	};
	const unplaced: Unplaced[] = [];
	for (const product of asked) if (only || also?.has(product.id)) at(product);

	const listed = new Set(answer.stock_snapshots.rows.map(({ key }) => key.source));
	for (const { key, sum } of answer.stock_snapshots.rows) {
		const product = productsById.get(key.product);
		if (product?.source === key.source)
			at(product).lots.push({
				region: regionFor(key.warehouse),
				on_hand: sum?.on_hand ?? '0',
				unit: key.unit
			});
	}
	const lines = request
		? [...answer.order_lines.rows.filter((line) => !request.about(line)), ...request.leaves]
		: answer.order_lines.rows;
	// a row and a sum may write one moment differently: both are told in one way, so that they sort and match alike
	const placedAt = (instant: string) => new Date(instant).toISOString();
	for (const line of lines) {
		const { order, group } = line;
		const product = productsById.get(line.product);
		// a line is saved only with its order and a product of that order's ledger
		if (!product || !order || !line.open_qty) continue;
		at(product).lines.push({
			kind: 'order',
			lineId: line.id,
			line: line.id,
			orderId: order.id,
			orderNumber: order.number,
			direction: order.direction,
			linked: order.linked,
			ownerId: order.owner,
			ownerName: order.owner_name ?? null,
			batchLabel: group ? `B${group.sequence}` : '',
			date: group?.estimated_delivery_date ?? order.estimated_delivery_date ?? null,
			openQty: line.open_qty,
			reserved: order.direction === 'sales' ? line.reserved : '0',
			unit: line.unit,
			orderedOn: order.ordered_on,
			createdAt: placedAt(line.created_at),
			regionKey: regionFor(order.warehouse),
			unaudited: order.unaudited,
			held: Boolean(line.$approval)
		});
	}
	// what the sums hold beyond the lines read in full is others': in the same buckets, less what was read. Two live
	// reads may stand a moment apart, so a bucket the full read already emptied is gone
	const bucket = (...key: readonly (string | boolean | null | undefined)[]) =>
		JSON.stringify(key.map((value) => value ?? null));
	const rest = new Map(
		others.map((row) => {
			const { key, sum, count } = row;
			return [
				bucket(
					key.product,
					key.unit,
					placedAt(key.created_at),
					key['order.direction'],
					key['order.warehouse'],
					key['order.linked'],
					key['order.unaudited'],
					key['order.ordered_on'],
					key['order.estimated_delivery_date'],
					key['group.estimated_delivery_date']
				),
				{
					row,
					lines: count,
					open: BigDecimal.fromStringUnsafe(sum?.open_qty ?? '0'),
					reserved: BigDecimal.fromStringUnsafe(sum?.reserved ?? '0')
				}
			];
		})
	);
	for (const line of answer.order_lines.rows) {
		const { order, group } = line;
		const key = bucket(
			line.product,
			line.unit,
			placedAt(line.created_at),
			order?.direction,
			order?.warehouse,
			order?.linked,
			order?.unaudited,
			order?.ordered_on,
			order?.estimated_delivery_date,
			group?.estimated_delivery_date
		);
		const found = rest.get(key);
		if (!found) continue;
		const lines = found.lines - 1;
		if (lines <= 0) rest.delete(key);
		else
			rest.set(key, {
				...found,
				lines,
				open: BigDecimal.subtract(found.open, BigDecimal.fromStringUnsafe(line.open_qty ?? '0')),
				reserved: BigDecimal.subtract(found.reserved, BigDecimal.fromStringUnsafe(line.reserved))
			});
	}
	for (const [key, { row, lines, open, reserved }] of rest) {
		const product = productsById.get(row.key.product);
		const direction = row.key['order.direction'];
		if (!product || !direction) continue;
		at(product).lines.push({
			kind: 'others',
			lineId: `others:${key}`,
			lines,
			direction,
			linked: row.key['order.linked'] === true,
			date:
				row.key['group.estimated_delivery_date'] ??
				row.key['order.estimated_delivery_date'] ??
				null,
			openQty: formatQty(open),
			reserved: direction === 'sales' ? formatQty(reserved) : '0',
			unit: row.key.unit,
			orderedOn: row.key['order.ordered_on'] ?? null,
			createdAt: placedAt(row.key.created_at),
			regionKey: regionFor(row.key['order.warehouse']),
			unaudited: row.key['order.unaudited'] === true,
			held: false
		});
	}
	// the lines open in Kingdee whose order this workspace does not hold; one it holds counts from its own lines
	for (const { source, entries, observed_at } of answer.source_stock_commitments.rows)
		for (const entry of entries)
			for (const open of entry.orders ?? []) {
				if (open.order_id) continue;
				const product = productsByCode.get(JSON.stringify([source?.id, entry.product_code]));
				if (!product) {
					if (only) continue;
					unplaced.push({ reference: open.reference, product: entry.product_code });
					continue;
				}
				const direction = entry.direction === 'out' ? 'sales' : 'purchasing';
				at(product).lines.push({
					kind: 'order',
					lineId: `kingdee:${direction}:${open.reference}:${open.delivery_on ?? ''}`,
					line: null,
					orderId: null,
					orderNumber: open.reference,
					direction,
					linked: true,
					ownerId: null,
					ownerName: 'Kingdee',
					batchLabel: '',
					date: open.delivery_on ?? null,
					openQty: open.quantity,
					reserved: '0',
					unit: entry.unit ?? product.unit ?? '',
					orderedOn: null,
					createdAt: placedAt(observed_at),
					regionKey: regionFor(entry.warehouse),
					unaudited: false,
					held: false
				});
			}

	const daysAhead = Map.groupBy(answer.stock_balance_history?.rows ?? [], ({ source, product }) =>
		JSON.stringify([source, product])
	);
	return {
		unplaced,
		regionOf: regionFor,
		regionLabel: (regionKey) => regionLabelOf(regionKey, warehouses),
		products: [...held].map(([product, { lots, lines }]) => {
			const ledger = ledgers.get(product.source);
			const units = new Set(
				(lots.length > 0 ? lots.map((lot) => lot.unit ?? product.unit) : [product.unit]).map(
					normalizeUnit
				)
			);
			const unit = units.size === 1 ? (lots[0]?.unit ?? product.unit ?? null) : null;
			const dated_ahead = datedAhead(
				daysAhead.get(JSON.stringify([product.source, product.id])) ?? [],
				unit
			);
			const stock =
				unit === null || dated_ahead === null || !listed.has(product.source)
					? null
					: lots.reduce<Map<string | null, BigDecimal.BigDecimal> | null>((byRegion, lot) => {
							const quantity = toBaseQty(lot.on_hand, lot.unit ?? unit, unit);
							if (byRegion === null || quantity === null) return null;
							return byRegion.set(
								lot.region,
								BigDecimal.sum(byRegion.get(lot.region) ?? ZERO, quantity)
							);
						}, new Map());
			return {
				product,
				unit,
				stock,
				lines,
				dated_ahead: dated_ahead ?? [],
				stock_as_of: ledger && listed.has(product.source) ? confirmedAt(ledger, feeds.stock) : null,
				days_read_at: ledger ? confirmedAt(ledger, feeds.days) : null
			};
		})
	};
}

/** The four figures that decide what can be reserved, all regions together or in one. Text in the stock's unit. */
export type StockFigures = {
	/** Physically in stock, as Kingdee last confirmed it; `null` before the first read or where units do not convert. */
	readonly stock: string | null;
	readonly reserved: string | null;
	/** Due today, and not reserved. */
	readonly due: string | null;
	/** `stock - reserved - due`: what can still be reserved. */
	readonly available: string | null;
};
/** One warehouse region's part; a `null` key is stock in a warehouse this workspace does not know. */
export type RegionStock = StockFigures & {
	readonly region_key: string | null;
	readonly region: string | null;
};
/** One product: its projection over all regions, its figures over all regions together, and each region's own. */
export type ProjectedStock = StockFigures & {
	readonly $id: Id<'products'>;
	readonly source_id: Id<'sys_integration'>;
	readonly product: string;
	readonly code: string;
	readonly unit: string | null;
	readonly stock_as_of: string | null;
	readonly short_from: PlainDate | null;
	/** Something of it is sold or bought from today on. */
	readonly planned: boolean;
	readonly regions: readonly RegionStock[];
	readonly parts: ProductParts;
	readonly projection: Projection;
};
/** And whether Kingdee confirmed its stock recently enough to reserve from. */
export type ProductStock = ProjectedStock & { readonly stock_fresh: boolean };

/**
 * Every product's projection and figures, in all and in each region, as the pages show them; `freshness` is how long
 * a stock reading stays fresh, which `freshAt` tells at a time. Nothing of it changes with the time of day.
 */
export function stockProjection(
	answer: StockAvailabilityAnswer,
	{ today, ...asked }: Asked & { readonly today: PlainDate }
) {
	const { products, unplaced, regionOf, regionLabel } = stockParts(answer, asked);
	return {
		unplaced,
		regionOf,
		freshness: Duration.toMillis(
			Duration.minutes(
				answer.commercial_settings.rows[0]?.stock_fresh_minutes ?? DEFAULT_STOCK_FRESH_MINUTES
			)
		),
		products: products.map((parts): ProjectedStock => {
			const { product, unit, stock, lines, dated_ahead, stock_as_of } = parts;
			const projection = project({ today, stock, unit, lines, datedAhead: dated_ahead });
			const other = lines.find((line) => unit && toBaseQty('1', line.unit, unit) === null)?.unit;
			const shown = (value: BigDecimal.BigDecimal) => (projection.known ? formatQty(value) : null);
			return {
				$id: product.id,
				source_id: product.source,
				product: product.name,
				code: product.source_number ?? product.external_code,
				unit: unit && other ? `${unit} / ${other}` : (unit ?? other ?? product.unit ?? null),
				stock_as_of,
				stock: projection.stocked ? formatQty(projection.stock) : null,
				reserved: shown(projection.reserved),
				due: shown(projection.due),
				available: shown(
					BigDecimal.subtract(
						BigDecimal.subtract(projection.stock, projection.reserved),
						projection.due
					)
				),
				short_from: firstShort(projection)?.from ?? null,
				planned: projection.deliveries.length + projection.arrivals.length > 0,
				regions: projection.regions.map((region) => ({
					region_key: region.regionKey,
					region: regionLabel(region.regionKey),
					stock: projection.stocked ? formatQty(region.stock) : null,
					reserved: shown(region.reserved),
					due: shown(region.due),
					available: shown(region.available)
				})),
				parts,
				projection
			};
		})
	};
}
/** A product's projection as it stands at `now` (epoch milliseconds): whether its stock is fresh. */
export const freshAt = (product: ProjectedStock, freshness: number, now: number): ProductStock => ({
	...product,
	stock_fresh:
		product.stock_as_of !== null && Math.abs(now - Date.parse(product.stock_as_of)) < freshness
});
/** Every product's projection and figures, in all and in each region, as they stand at `now`. */
export function stockAvailability(
	answer: StockAvailabilityAnswer,
	{ now, ...asked }: Asked & { readonly today: PlainDate; readonly now: number }
): Pick<StockParts, 'unplaced' | 'regionOf'> & { readonly products: readonly ProductStock[] } {
	const { unplaced, regionOf, freshness, products } = stockProjection(answer, asked);
	return { unplaced, regionOf, products: products.map((one) => freshAt(one, freshness, now)) };
}

/** Whether there is anything to show of a product from today on: stock, or something sold or bought. */
export const isLive = ({ projection, planned }: Pick<ProductStock, 'projection' | 'planned'>) =>
	planned || !projection.stocked || !BigDecimal.isZero(projection.stock);

/** Every region together, or one region's key; stock in a warehouse this workspace does not know is `none`. */
export type StockScope = 'all' | 'none' | (string & {});
export const scopeOf = (region: Pick<RegionStock, 'region_key'>): StockScope =>
	region.region_key ?? 'none';
