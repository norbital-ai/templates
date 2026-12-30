// Pure zero-runtime-dep stock availability assembly, freshness evaluation, and Kingdee ledger feed metadata service.
import {
	DECIMAL_ZERO,
	Instant,
	addDecimal,
	cmpDecimal,
	parseDecimalUnsafe,
	subDecimal,
	type Id,
	type PlainDate,
	type ScaledDecimal
} from '@norbital-ai/fuselage/pure';
import type { QueryAnswer, QueryRow, Row } from '@norbital-ai/fuselage';
import { firstOfMonth } from '../period/+service.js';
import {
	datedAhead,
	firstShort,
	project,
	type DatedAhead,
	type OpenLine,
	type Projection,
	type UnplacedProduct
} from '../projection/+service.js';
import {
	DEFAULT_STOCK_FRESH_MINUTES,
	formatQty,
	normalizeUnit,
	regionKeyOf,
	regionLabelOf,
	toBaseQty
} from '../quantities/+service.js';

/** Every ledger. An answer too long to hold them all fails instead of leaving one out. */
export const ledgersRead = {
	name: 'default',
	where: { integration: { eq: 'kingdee' } }
} as const;

/** The Kingdee feeds whose figures a page judges for freshness. */
export const feeds = {
	stock: 'stock_snapshots.sync.kingdee',
	days: 'stock_balance_history.sync.days',
	commitments: 'source_stock_commitments.sync.kingdee',
	lotCosts: 'source_lot_costs.sync.kingdee',
	credit: 'credit_snapshots.sync.kingdee',
	orders: 'orders.sync.kingdee',
	orderLines: 'order_lines.sync.kingdee'
} as const;

type Ledger = Pick<Row<'sys_integration'>, 'state' | 'status'>;

/** Only a completed read confirms a feed. A connection, a clock tick or a failure cannot confirm it. */
export const confirmedAt = (
	{ state, status }: Ledger,
	feed: (typeof feeds)[keyof typeof feeds]
): string | null => (state === 'connected' ? (status?.observed?.[feed] ?? null) : null);

/** Every open sales and purchase line as it is stored, what still waits for approval included. */
export const openLinesRead = {
	name: 'schedule',
	where: {
		open_qty: { gt: '0' },
		order: { is: { active: { eq: true } } }
	},
	limit: 10_000
} as const;

export const daysAheadRead = (today: PlainDate, products?: readonly Id<'products'>[]) =>
	({
		name: 'days',
		where: { on_date: { gte: today }, ...(products ? { product: { in: products } } : {}) },
		limit: 10_000
	}) as const;

export const pastDaysRead = (
	from: PlainDate,
	until: PlainDate,
	of?: { readonly source: Id<'sys_integration'>; readonly product: Id<'products'> }
) =>
	({
		name: 'days',
		where: {
			...(of ? { source: { eq: of.source }, product: { eq: of.product } } : {}),
			on_date: { gte: firstOfMonth(from), lt: until }
		},
		limit: 10_000
	}) as const;

type Product = QueryRow<'products', 'stock'>;
export type StoredLine = QueryRow<'order_lines', 'schedule'>;
export type StockLedgerRow = Pick<Row<'sys_integration'>, 'id' | 'state' | 'status'>;

export type CommitmentSummaryEntry = {
	readonly direction: 'out' | 'in';
	readonly product_code: string;
	readonly warehouse?: string | null | undefined;
	readonly unit?: string | null | undefined;
	readonly delivery_on?: PlainDate | null | undefined;
	readonly quantity: string;
	readonly order_count: number;
};

export type StockCommitmentRow =
	| QueryRow<'source_stock_commitments', 'default'>
	| {
			readonly source: { readonly id: Id<'sys_integration'>; readonly name: string } | null;
			readonly observed_at: string;
			readonly entries?: undefined;
			readonly summary_entries?: readonly CommitmentSummaryEntry[] | null | undefined;
	  };

/** Chooses the full commitments query when the viewer's policy grants `entries`, else the non-leaking aggregate `summary` query. */
export const commitmentQueryFor = (hasFullEntries: boolean): 'default' | 'summary' =>
	hasFullEntries ? 'default' : 'summary';

export type StockAvailabilityAnswer = {
	readonly sys_integration: { readonly rows: readonly StockLedgerRow[] };
	readonly products: { readonly rows: readonly Product[] };
	readonly commercial_settings: {
		readonly rows: readonly (Pick<Row<'commercial_settings'>, 'stock_fresh_minutes'> & {
			readonly reservation_release_days?: number | null;
		})[];
	};
	readonly warehouses: { readonly rows: readonly QueryRow<'warehouses', 'row'>[] };
	readonly stock_snapshots: {
		readonly rows: readonly {
			readonly key: {
				readonly source: Id<'sys_integration'>;
				readonly product: Id<'products'>;
				readonly warehouse: Id<'warehouses'> | null;
				readonly unit: string | null;
			};
			readonly sum?: { readonly on_hand?: string | null };
		}[];
	};
	readonly order_lines: { readonly rows: readonly StoredLine[] };
	readonly source_stock_commitments: {
		readonly rows: readonly StockCommitmentRow[];
	};
	readonly stock_balance_history?: {
		readonly rows: readonly QueryRow<'stock_balance_history', 'days'>[];
	};
};

export const othersRead = {
	name: 'flow',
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
} as const;
export type OthersRow = QueryAnswer<'order_lines', typeof othersRead>['rows'][number];

export type Unplaced = UnplacedProduct;

export type ProductParts = {
	readonly product: Product;
	readonly unit: string | null;
	readonly stock: ReadonlyMap<string | null, ScaledDecimal> | null;
	readonly lines: readonly OpenLine[];
	readonly dated_ahead: readonly DatedAhead[];
	readonly stock_as_of: string | null;
	readonly days_read_at: string | null;
};

export type StockParts = {
	readonly products: readonly ProductParts[];
	readonly unplaced: readonly Unplaced[];
	readonly regionOf: (warehouse: string | null | undefined) => string | null;
	readonly regionLabel: (regionKey: string | null) => string | null;
};

export type Asked = {
	readonly only?: ReadonlySet<Id<'products'>> | undefined;
	readonly also?: ReadonlySet<Id<'products'>> | undefined;
	readonly others?: readonly OthersRow[] | undefined;
	readonly request?:
		| {
				readonly about: (line: StoredLine) => boolean;
				readonly leaves: readonly StoredLine[];
		  }
		| undefined;
};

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
	const placedAt = (instant: string) => Instant.parse(instant) ?? new Date(instant).toISOString();
	for (const line of lines) {
		const { order, group } = line;
		const product = productsById.get(line.product);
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
					open: parseDecimalUnsafe(sum?.open_qty ?? '0'),
					reserved: parseDecimalUnsafe(sum?.reserved ?? '0')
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
		const nextLines = found.lines - 1;
		if (nextLines <= 0) rest.delete(key);
		else
			rest.set(key, {
				...found,
				lines: nextLines,
				open: subDecimal(found.open, parseDecimalUnsafe(line.open_qty ?? '0')),
				reserved: subDecimal(found.reserved, parseDecimalUnsafe(line.reserved))
			});
	}
	for (const [key, { row, lines: count, open, reserved }] of rest) {
		const product = productsById.get(row.key.product);
		const direction = row.key['order.direction'];
		if (!product || !direction) continue;
		at(product).lines.push({
			kind: 'others',
			lineId: `others:${key}`,
			lines: count,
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
	for (const commitment of answer.source_stock_commitments.rows) {
		const { source, observed_at } = commitment;
		if ('entries' in commitment && Array.isArray(commitment.entries)) {
			for (const entry of commitment.entries)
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
		} else if (Array.isArray(commitment.summary_entries)) {
			// Policy-restricted summary query: anonymous aggregate demand/supply with zero order reference leakage.
			for (const [idx, entry] of commitment.summary_entries.entries()) {
				const product = productsByCode.get(JSON.stringify([source?.id, entry.product_code]));
				if (!product) continue;
				const direction = entry.direction === 'out' ? 'sales' : 'purchasing';
				at(product).lines.push({
					kind: 'others',
					lineId: `kingdee-summary:${direction}:${entry.product_code}:${entry.warehouse ?? ''}:${entry.delivery_on ?? ''}:${idx}`,
					lines: Math.max(1, entry.order_count),
					direction,
					linked: true,
					date: entry.delivery_on ?? null,
					openQty: entry.quantity,
					reserved: '0',
					unit: entry.unit ?? product.unit ?? '',
					orderedOn: null,
					createdAt: placedAt(observed_at),
					regionKey: regionFor(entry.warehouse),
					unaudited: false,
					held: false
				});
			}
		}
	}

	const daysAhead = new Map<
		string,
		NonNullable<StockAvailabilityAnswer['stock_balance_history']>['rows'][number][]
	>();
	for (const row of answer.stock_balance_history?.rows ?? []) {
		const k = JSON.stringify([row.source, row.product]);
		const list = daysAhead.get(k);
		if (list) list.push(row);
		else daysAhead.set(k, [row]);
	}

	return {
		unplaced,
		regionOf: regionFor,
		regionLabel: (regionKey) => regionLabelOf(regionKey, warehouses),
		products: [...held].map(([product, { lots, lines: productLines }]) => {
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
					: lots.reduce<Map<string | null, ScaledDecimal> | null>((byRegion, lot) => {
							const quantity = toBaseQty(lot.on_hand, lot.unit ?? unit, unit);
							if (byRegion === null || quantity === null) return null;
							return byRegion.set(
								lot.region,
								addDecimal(byRegion.get(lot.region) ?? DECIMAL_ZERO, quantity)
							);
						}, new Map());
			return {
				product,
				unit,
				stock,
				lines: productLines,
				dated_ahead: dated_ahead ?? [],
				stock_as_of: ledger && listed.has(product.source) ? confirmedAt(ledger, feeds.stock) : null,
				days_read_at: ledger ? confirmedAt(ledger, feeds.days) : null
			};
		})
	};
}

export type StockFigures = {
	readonly stock: string | null;
	readonly reserved: string | null;
	readonly due: string | null;
	readonly available: string | null;
};

export type RegionStock = StockFigures & {
	readonly region_key: string | null;
	readonly region: string | null;
};

export type ProjectedStock = StockFigures & {
	readonly $id: Id<'products'>;
	readonly source_id: Id<'sys_integration'>;
	readonly product: string;
	readonly code: string;
	readonly unit: string | null;
	readonly stock_as_of: string | null;
	readonly short_from: PlainDate | null;
	readonly planned: boolean;
	readonly regions: readonly RegionStock[];
	readonly parts: ProductParts;
	readonly projection: Projection;
};

export type ProductStock = ProjectedStock & { readonly stock_fresh: boolean };

export function stockProjection(
	answer: StockAvailabilityAnswer,
	{
		today,
		includeUnauditedSales,
		includeUnauditedPurchases,
		...asked
	}: Asked & {
		readonly today: PlainDate;
		readonly includeUnauditedSales?: boolean;
		readonly includeUnauditedPurchases?: boolean;
	}
) {
	const { products, unplaced, regionOf, regionLabel } = stockParts(answer, asked);
	const freshMinutes =
		answer.commercial_settings.rows[0]?.stock_fresh_minutes ?? DEFAULT_STOCK_FRESH_MINUTES;
	const reservationReleaseDays =
		answer.commercial_settings.rows[0]?.reservation_release_days ?? null;
	return {
		unplaced,
		regionOf,
		regionLabel,
		freshness: freshMinutes * 60_000,
		reservationReleaseDays,
		products: products.map((parts): ProjectedStock => {
			const { product, unit, stock, lines, dated_ahead, stock_as_of } = parts;
			const projection = project({
				today,
				stock,
				unit,
				lines,
				datedAhead: dated_ahead,
				...(includeUnauditedSales !== undefined ? { includeUnauditedSales } : {}),
				...(includeUnauditedPurchases !== undefined ? { includeUnauditedPurchases } : {})
			});
			const other = lines.find((line) => unit && toBaseQty('1', line.unit, unit) === null)?.unit;
			const shown = (value: ScaledDecimal) => (projection.known ? formatQty(value) : null);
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
					subDecimal(subDecimal(projection.stock, projection.reserved), projection.due)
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

export const freshAt = (product: ProjectedStock, freshness: number, now: number): ProductStock => ({
	...product,
	stock_fresh:
		product.stock_as_of !== null && Math.abs(now - Date.parse(product.stock_as_of)) < freshness
});

export function stockAvailability(
	answer: StockAvailabilityAnswer,
	{ now, ...asked }: Asked & { readonly today: PlainDate; readonly now: number }
): Pick<StockParts, 'unplaced' | 'regionOf'> & { readonly products: readonly ProductStock[] } {
	const { unplaced, regionOf, freshness, products } = stockProjection(answer, asked);
	return { unplaced, regionOf, products: products.map((one) => freshAt(one, freshness, now)) };
}

export const isLive = ({ projection, planned }: Pick<ProductStock, 'projection' | 'planned'>) =>
	planned || !projection.stocked || cmpDecimal(projection.stock, DECIMAL_ZERO) !== 0;

export type StockScope = 'all' | 'none' | (string & {});
export const scopeOf = (region: Pick<RegionStock, 'region_key'>): StockScope =>
	region.region_key ?? 'none';
