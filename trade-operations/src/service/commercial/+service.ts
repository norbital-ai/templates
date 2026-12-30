// Pure zero-runtime-dep commercial line pricing, canonical JSON, contract snapshots, and floor evaluation service.
import {
	DECIMAL_ZERO,
	addDecimal,
	cmpDecimal,
	divDecimal,
	formatDecimalFixed,
	formatDecimalPlain,
	mulDecimal,
	parseDecimal,
	parseDecimalUnsafe,
	roundDecimal,
	subDecimal,
	type Decimal,
	type Id,
	type ScaledDecimal
} from '@norbital-ai/fuselage/pure';
import type { Row } from '@norbital-ai/fuselage';
import { validUntil } from '../period/+service.js';
import { currencyDigits, unitRatio } from '../quantities/+service.js';

const ONE: ScaledDecimal = { value: 1n, scale: 0 };
const HUNDRED: ScaledDecimal = { value: 100n, scale: 0 };

const compareAscii = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

export function price(
	document: Pick<Row<'orders'>, 'currency' | 'tax_inclusive'>,
	line: {
		readonly quantity: string;
		readonly unit_price: string;
		readonly discount_pct: string;
		readonly tax_rate: string;
	}
): {
	readonly currency: Row<'orders'>['currency'];
	readonly net: Decimal;
	readonly tax: Decimal;
	readonly total: Decimal;
} {
	const digits = currencyDigits(document.currency);
	const qty = parseDecimalUnsafe(line.quantity);
	const unitPrice = parseDecimalUnsafe(line.unit_price);
	const discountPct = parseDecimalUnsafe(line.discount_pct);
	const taxRate = parseDecimalUnsafe(line.tax_rate);
	const base =
		divDecimal(
			mulDecimal(mulDecimal(qty, unitPrice), subDecimal(HUNDRED, discountPct)),
			HUNDRED,
			12,
			'half-from-zero'
		) ?? DECIMAL_ZERO;
	const taxFraction = divDecimal(taxRate, HUNDRED, 6, 'half-from-zero') ?? DECIMAL_ZERO;
	const factor = addDecimal(ONE, taxFraction);
	const gross = roundDecimal(base, digits, 'half-from-zero');
	const net = document.tax_inclusive
		? (divDecimal(gross, factor, digits, 'half-from-zero') ?? DECIMAL_ZERO)
		: gross;
	const tax = document.tax_inclusive
		? subDecimal(gross, net)
		: (divDecimal(mulDecimal(net, taxRate), HUNDRED, digits, 'half-from-zero') ?? DECIMAL_ZERO);
	const total = addDecimal(net, tax);
	return {
		currency: document.currency,
		net: formatDecimalFixed(net, digits),
		tax: formatDecimalFixed(tax, digits),
		total: formatDecimalFixed(total, digits)
	};
}

/** Deterministic canonical JSON stringification (sorted keys) for content hashing. */
export function canonicalJson(value: unknown): string {
	const keys = new Set<string>();
	JSON.stringify(value, (key, item: unknown) => {
		keys.add(key);
		return item;
	});
	return JSON.stringify(value, [...keys].sort(compareAscii));
}

type Header = Pick<
	Row<'orders'>,
	| 'id'
	| 'direction'
	| 'currency'
	| 'tax_inclusive'
	| 'trade'
	| 'party_order_no'
	| 'delivery_address'
	| 'ordered_on'
	| 'warehouse'
	| 'estimated_delivery_date'
	| 'payment_time'
	| 'contract_remarks'
>;

/** The names an order's references print as: its settlement method, the party's contact and derived line packaging. */
export type Named = {
	readonly payment_terms: string;
	readonly contact: { readonly name: string; readonly phone: string; readonly email: string };
	readonly packaging?: string;
};

export function snapshot(
	order: Header,
	party: Pick<Row<'parties'>, 'name' | 'external_code' | 'source_number'>,
	lines: readonly Omit<Row<'order_lines'>, 'packaging'>[],
	contractVersion: string,
	validityMonths: number,
	named: Named
) {
	let net: ScaledDecimal = DECIMAL_ZERO;
	let tax: ScaledDecimal = DECIMAL_ZERO;
	let total: ScaledDecimal = DECIMAL_ZERO;
	for (const l of lines) {
		net = addDecimal(net, parseDecimalUnsafe(l.net));
		tax = addDecimal(tax, parseDecimalUnsafe(l.tax));
		total = addDecimal(total, parseDecimalUnsafe(l.total));
	}
	const plain = (value: ScaledDecimal) => formatDecimalFixed(value, value.scale);
	return {
		order_id: order.id,
		warehouse: order.warehouse ?? '',
		party_code: party.source_number ?? party.external_code,
		party_name: party.name,
		direction: order.direction,
		currency: order.currency,
		tax_inclusive: order.tax_inclusive,
		valid_until: validUntil(order.ordered_on, validityMonths),
		payment_terms: named.payment_terms,
		payment_time: order.payment_time ?? '',
		shipping_terms:
			(order.trade.kind === 'foreign' ? order.trade.shipping_terms?.toUpperCase() : null) ?? '',
		packaging: named.packaging ?? '',
		delivery_on: order.estimated_delivery_date ?? '',
		contact: named.contact,
		party_order_no: order.party_order_no ?? '',
		delivery_address: order.delivery_address ?? '',
		contract_remarks: order.contract_remarks ?? '',
		contract_version: contractVersion,
		lines: [...lines]
			.sort((a, b) => compareAscii(a.id, b.id))
			.map((l) => ({
				id: l.id,
				...(l.source_entry_id ? { source_entry_id: l.source_entry_id } : {}),
				product: l.product,
				product_code: l.product_code,
				product_name: l.product_name,
				...(l.product_spec ? { product_spec: l.product_spec } : {}),
				unit: l.unit,
				quantity: l.quantity,
				unit_price: l.unit_price,
				discount_pct: l.discount_pct,
				tax_rate: l.tax_rate,
				net: l.net,
				tax: l.tax,
				total: l.total,
				floor_net: l.floor_net ?? ''
			})),
		net: plain(net),
		tax: plain(tax),
		total: plain(total)
	};
}

/** An order's commercial terms as its documents render them. */
export type Terms = ReturnType<typeof snapshot>;

/** What a floor is picked and priced by. */
export type Floor = Pick<
	Row<'pricing_floors'>,
	'product' | 'currency' | 'group_code' | 'effective_on' | 'unit' | 'floor_net'
>;

/** Converts a floor's net unit price (priced per `floor.unit`) into `lineUnit` (scale 8), or `null` when incompatible. */
export function floorNetInUnit(
	floor: Pick<Floor, 'unit' | 'floor_net'>,
	lineUnit: string
): string | null {
	if (floor.floor_net === null) return null;
	const ratio = unitRatio(floor.unit, lineUnit);
	if (ratio === null) return null;
	if (cmpDecimal(ratio, ONE) === 0) return floor.floor_net;
	const converted = divDecimal(parseDecimalUnsafe(floor.floor_net), ratio, 8, 'half-from-zero');
	return converted === undefined ? null : formatDecimalFixed(converted, 8);
}

/**
 * The floor a sales line is priced against: the newest row on or before the order date, in the order's currency and
 * warehouse region (one price per SKU per region per currency per day). A purchase has none.
 */
export function floorFor<F extends Floor>(
	order: {
		readonly direction: Row<'orders'>['direction'];
		readonly currency: string;
		readonly ordered_on: string;
	},
	group: string | null | undefined,
	line: { readonly product: string; readonly quantity?: string; readonly unit?: string },
	floors: readonly F[]
): F | undefined {
	if (order.direction !== 'sales' || group == null) return undefined;
	return floors
		.filter(
			(f) =>
				f.product === line.product &&
				f.currency === order.currency &&
				f.group_code === group &&
				f.effective_on <= order.ordered_on
		)
		.sort((a, b) => compareAscii(b.effective_on, a.effective_on))[0];
}

/** A floor read's answer beside what it was asked: only of those products and regions can it say there is no floor. */
export type FloorBook = {
	readonly groups: readonly string[];
	readonly products: readonly string[];
	readonly floors: readonly Floor[];
};

/** The floors to price a product against in a region; `null` until a read has answered for the two. */
export const floorsFor = (book: FloorBook | null, group: string, product: string) =>
	book?.groups.includes(group) && book.products.includes(product) ? book.floors : null;

/**
 * A line is below its floor when its own net unit price is: the price after discount, before tax, at the floor's
 * precision. The rounded line net over its quantity is not that price.
 */
export function quoteBelowFloor(
	line: Pick<Row<'order_lines'>, 'unit_price' | 'discount_pct' | 'tax_rate' | 'floor_net'>,
	inclusive: boolean
): boolean {
	if (line.floor_net === null) return false;
	const unitPrice = parseDecimal(String(line.unit_price).trim());
	const discountPct = parseDecimal(String(line.discount_pct).trim());
	const taxRate = parseDecimal(String(line.tax_rate).trim());
	const floor = parseDecimal(String(line.floor_net).trim());
	if (
		unitPrice === undefined ||
		discountPct === undefined ||
		taxRate === undefined ||
		floor === undefined
	)
		return false;
	const divisor = inclusive ? addDecimal(HUNDRED, taxRate) : HUNDRED;
	if (cmpDecimal(divisor, DECIMAL_ZERO) <= 0) return false;
	const charged = mulDecimal(unitPrice, subDecimal(HUNDRED, discountPct));
	const net = divDecimal(charged, divisor, floor.scale, 'half-from-zero');
	if (net === undefined) return false;
	return cmpDecimal(net, floor) < 0;
}

export type SalesLineFloorEvaluation<F extends Floor = Floor> =
	| { readonly status: 'missing' }
	| {
			readonly status: 'guide';
			readonly floor: F;
			readonly floorNet: string;
			readonly effectiveOn: string;
	  }
	| {
			readonly status: 'below' | 'met';
			readonly floor: F;
			readonly floorNet: string;
			readonly deltaNet: string | null;
			readonly effectiveOn: string;
	  };

/** Evaluates a live or saved sales line against the pricing floor book without throwing on partial numeric input. */
export function evaluateSalesLineFloor<F extends Floor>(input: {
	readonly order: {
		readonly direction: Row<'orders'>['direction'];
		readonly currency: string;
		readonly ordered_on: string;
		readonly tax_inclusive: boolean;
	};
	readonly groupCode: string | null | undefined;
	readonly product: string;
	readonly unit: string | null | undefined;
	readonly unitPrice: string | null | undefined;
	readonly discountPct?: string | null | undefined;
	readonly taxRate?: string | null | undefined;
	readonly floors: readonly F[];
}): SalesLineFloorEvaluation<F> {
	const resolvedUnit = input.unit?.trim() || undefined;
	const floor = floorFor(input.order, input.groupCode, { product: input.product }, input.floors);
	const floorNet =
		floor && resolvedUnit ? floorNetInUnit(floor, resolvedUnit) : (floor?.floor_net ?? null);
	if (!floor || floorNet === null) {
		return { status: 'missing' };
	}
	const priceText = input.unitPrice?.trim() ?? '';
	const parsedPrice = priceText === '' ? undefined : parseDecimal(priceText);
	const discountText = input.discountPct != null ? String(input.discountPct).trim() || '0' : '0';
	const taxText = input.taxRate?.trim() || '0';
	const parsedDiscount = parseDecimal(discountText);
	const parsedTax = parseDecimal(taxText);
	const parsedFloor = parseDecimal(floorNet.trim());
	if (
		parsedPrice === undefined ||
		(input.order.tax_inclusive && !input.taxRate?.trim()) ||
		parsedDiscount === undefined ||
		parsedTax === undefined ||
		parsedFloor === undefined
	)
		return { status: 'guide', floor, floorNet, effectiveOn: floor.effective_on };
	const divisor = input.order.tax_inclusive ? addDecimal(HUNDRED, parsedTax) : HUNDRED;
	const net =
		cmpDecimal(divisor, DECIMAL_ZERO) > 0
			? divDecimal(
					mulDecimal(parsedPrice, subDecimal(HUNDRED, parsedDiscount)),
					divisor,
					12,
					'half-from-zero'
				)
			: undefined;
	const deltaNet =
		net === undefined
			? null
			: formatDecimalPlain(roundDecimal(subDecimal(net, parsedFloor), 8, 'half-from-zero'));
	const below = quoteBelowFloor(
		{
			unit_price: priceText,
			discount_pct: discountText,
			tax_rate: taxText,
			floor_net: floorNet
		},
		input.order.tax_inclusive
	);
	return {
		status: below ? 'below' : 'met',
		floor,
		floorNet,
		deltaNet,
		effectiveOn: floor.effective_on
	};
}

// ── Scoped floor query window & clause builders (used by `./io.ts`) ──

/** Where a sales order's lines find their floors: its currency and warehouse region, on or before its date. */
export type FloorScope = {
	readonly currency: Row<'pricing_floors'>['currency'];
	readonly group_code: string;
	readonly on: Row<'pricing_floors'>['effective_on'];
	readonly products?: readonly Id<'products'>[];
};
export type PricedFloorScope = FloorScope & { readonly products: readonly Id<'products'>[] };

export type FloorBookClause = {
	readonly currency: { readonly eq: Row<'pricing_floors'>['currency'] };
	readonly group_code: { readonly eq: string };
	readonly product: { readonly in: readonly Id<'products'>[] };
};

/** Groups scopes by `(currency, group_code)` and computes the `[from, to]` effective-date window. */
export function scopedFloorBooks(scopes: readonly PricedFloorScope[]): {
	readonly from: Row<'pricing_floors'>['effective_on'];
	readonly to: Row<'pricing_floors'>['effective_on'];
	readonly books: readonly FloorBookClause[];
} | null {
	const dates = scopes.map((scope) => scope.on).toSorted(compareAscii);
	const from = dates[0];
	const to = dates.at(-1);
	if (from === undefined || to === undefined) return null;
	const grouped = new Map<string, PricedFloorScope[]>();
	for (const scope of scopes) {
		const key = JSON.stringify([scope.currency, scope.group_code]);
		const list = grouped.get(key);
		if (list) list.push(scope);
		else grouped.set(key, [scope]);
	}
	const books: FloorBookClause[] = [];
	for (const priced of grouped.values()) {
		const products = [...new Set(priced.flatMap((scope) => scope.products))];
		const first = priced[0];
		if (first && products.length > 0) {
			books.push({
				currency: { eq: first.currency },
				group_code: { eq: first.group_code },
				product: { in: products }
			});
		}
	}
	return books.length > 0 ? { from, to, books } : null;
}

/** Builds the second-pass `or` clauses combining each product's baseline date and any updates up to `to`. */
export function scopedFloorClauses(
	datedRows: readonly {
		readonly key: {
			readonly product: Id<'products'>;
			readonly currency: Row<'pricing_floors'>['currency'];
			readonly group_code: string;
		};
		readonly max?: { readonly effective_on?: Row<'pricing_floors'>['effective_on'] | null };
	}[],
	books: readonly FloorBookClause[],
	from: Row<'pricing_floors'>['effective_on'],
	to: Row<'pricing_floors'>['effective_on']
) {
	const oldest = datedRows.flatMap(({ key, max }) =>
		max?.effective_on
			? [
					{
						product: { eq: key.product },
						currency: { eq: key.currency },
						group_code: { eq: key.group_code },
						effective_on: { eq: max.effective_on }
					}
				]
			: []
	);
	const since =
		from === to ? [] : books.map((book) => ({ ...book, effective_on: { gt: from, lte: to } }));
	return [...oldest, ...since];
}
