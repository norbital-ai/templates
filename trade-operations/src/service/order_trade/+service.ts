// Pure zero-runtime-dep order trade kind, currency/locale derivation, delivery address, workbook schemas, order scopes, and totals service.
import {
	DECIMAL_ZERO,
	addDecimal,
	formatDecimalFixed,
	parseDecimalUnsafe,
	type PlainDate,
	type ScaledDecimal
} from '@norbital-ai/fuselage/pure';
import type { InputFields, Row } from '@norbital-ai/fuselage';
import { workspaceCurrency } from '../period/+service.js';
import { currencyDigits, displayUnit, qtyToDisplay } from '../quantities/+service.js';

/** Incoterms 2020. Documents print the code in capitals. */
export const incoterms = [
	'exw',
	'fca',
	'fas',
	'fob',
	'cfr',
	'cif',
	'cpt',
	'cip',
	'dap',
	'dpu',
	'ddp'
] as const;

export const orderTrade = {
	kind: 'union',
	by: 'kind',
	arms: {
		domestic: {},
		foreign: {
			shipping_terms: { kind: 'enum', values: incoterms, optional: true }
		}
	}
} as const;

export type OrderTrade = Row<'orders'>['trade'];

/** What a new order, sales or purchase, starts with once its type is chosen: a domestic one is priced with its tax. */
export const tradeStart = <T extends Pick<OrderTrade, 'kind'>>(
	kind: OrderTrade['kind'],
	supplied: { readonly tax_inclusive?: boolean | undefined; readonly trade?: T | undefined }
) => ({
	tax_inclusive: supplied.tax_inclusive ?? kind === 'domestic',
	trade: supplied.trade?.kind === kind ? supplied.trade : { kind }
});

/**
 * The currency a new order, sales or purchase, takes from the party picked for it: the party's own, on a domestic order,
 * until someone types another. `null` leaves the order's as it is.
 */
export const partyCurrency = <C extends string>(
	order: { readonly trade: unknown; readonly currency: unknown; readonly typed: boolean },
	before: C | undefined,
	next: C | undefined
) =>
	order.trade === 'domestic' && (!order.typed || order.currency === before)
		? (next ?? workspaceCurrency)
		: null;

/** Document language derived from order type: domestic → Chinese, foreign → English. */
export const orderLocale = (trade: Pick<OrderTrade, 'kind'> | null | undefined): 'zh' | 'en' =>
	trade?.kind === 'foreign' ? 'en' : 'zh';

/** A warehouse's workspace address override, else its Kingdee-synced address, falling back to its name. */
export const warehousePlace = (
	warehouse:
		| {
				readonly name?: string | null;
				readonly address?: string | null;
				readonly address_override?: string | null;
		  }
		| null
		| undefined
): string | null => {
	const override = warehouse?.address_override?.trim();
	if (override) return override;
	const address = warehouse?.address?.trim();
	if (address) return address;
	const name = warehouse?.name?.trim();
	return name || null;
};

/** Whether a settlement term denotes buyer self-pickup from the seller's warehouse (e.g. 款到自提). */
export const isSelfPickupTerms = (name: string | null | undefined): boolean =>
	Boolean(name && /(?:自提|self[- ]?pick\s?up|\bexw\b)/i.test(name));

/** Default order delivery/pickup address: warehouse for purchases and self-pickup sales, otherwise party address falling back to warehouse. */
export const defaultDeliveryAddress = (
	direction: 'sales' | 'purchasing',
	{
		warehouse,
		partyAddress,
		selfPickup
	}: {
		readonly warehouse?: string | null | undefined;
		readonly partyAddress?: string | null | undefined;
		readonly selfPickup?: boolean | undefined;
	}
): string | null =>
	direction === 'purchasing' || selfPickup
		? (warehouse ?? null)
		: (partyAddress ?? warehouse ?? null);

// ── Workbook schemas (shared by Import, Download template, and Export) ──

export const orderWorkbook = {
	number: { kind: 'text', optional: true },
	direction: { kind: 'enum', values: ['sales', 'purchasing'] },
	trade_kind: { kind: 'enum', values: ['domestic', 'foreign'], optional: true },
	delivery_date: { kind: 'date', optional: true },
	party_code: { kind: 'text' },
	owner: { kind: 'text', optional: true },
	warehouse_code: { kind: 'text', optional: true },
	ordered_on: { kind: 'date', optional: true },
	currency: { kind: 'currency', optional: true },
	tax_inclusive: { kind: 'bool', optional: true },
	// the Kingdee settlement method's code
	payment_terms: { kind: 'text', optional: true },
	shipping_terms: { kind: 'enum', values: incoterms, optional: true },
	// the name of one of the party's contacts
	contact: { kind: 'text', optional: true },
	party_order_no: { kind: 'text', optional: true },
	delivery_address: { kind: 'text', optional: true },
	logistics_handler: { kind: 'text', optional: true },
	contract_remarks: { kind: 'text', optional: true }
} as const satisfies InputFields;

export const orderLineWorkbook = {
	order_number: { kind: 'text' },
	line_key: { kind: 'text', optional: true },
	product_code: { kind: 'text' },
	quantity: { kind: 'number' },
	unit_price: { kind: 'number', optional: true },
	discount_pct: { kind: 'number', optional: true },
	tax_rate: { kind: 'number', optional: true }
} as const satisfies InputFields;

export const partyWorkbook = {
	ledger: { kind: 'text' },
	external_code: { kind: 'text' },
	source_number: { kind: 'text', optional: true },
	name: { kind: 'text' },
	kind: { kind: 'enum', values: ['customer', 'supplier', 'both'] },
	currency: { kind: 'currency' },
	active: { kind: 'bool' },
	related_party: { kind: 'bool', optional: true },
	address: { kind: 'text', optional: true },
	phone: { kind: 'text', optional: true }
} as const satisfies InputFields;

export const warehouseWorkbook = {
	ledger: { kind: 'text' },
	external_code: { kind: 'text' },
	source_number: { kind: 'text', optional: true },
	name: { kind: 'text' },
	address: { kind: 'text', optional: true },
	group_code: { kind: 'text', optional: true },
	active: { kind: 'bool' }
} as const satisfies InputFields;

export const commissionRuleWorkbook = {
	code: { kind: 'text', default: 'default' },
	currency: { kind: 'currency' },
	effective_on: { kind: 'date' },
	effective_until: { kind: 'date', optional: true },
	basis_unit: { kind: 'text', optional: true },
	fixed_rate: { kind: 'number' },
	spread_pct: { kind: 'number' },
	eligibility_expression: { kind: 'text' },
	amount_expression: { kind: 'text' },
	parameters: { kind: 'text', optional: true },
	paid_by: { kind: 'enum', values: ['payment_terms', 'thirty_days'], optional: true },
	active: { kind: 'bool', optional: true }
} as const satisfies InputFields;

// ── Order list scopes & totals aggregation ──

export const orderScopes = ['active', 'fulfilled', 'archived', 'all'] as const;
export type OrderScope = (typeof orderScopes)[number];

export const ordersIn = {
	/** Something of it is still to move, and Kingdee has not closed it. */
	active: {
		active: { eq: true },
		or: [
			{ line_count: { eq: 0 } },
			{ open_line_count: { gt: 0 } },
			{ unreported_line_count: { gt: 0 } }
		]
	},
	/** All of it moved, or Kingdee closed it. */
	fulfilled: {
		voided: { eq: false },
		or: [
			{ active: { eq: false } },
			{
				line_count: { gt: 0 },
				open_line_count: { eq: 0 },
				unreported_line_count: { eq: 0 }
			}
		]
	},
	/** Archived here or voided in Kingdee. */
	archived: { voided: { eq: true } },
	all: {}
} as const satisfies Readonly<Record<OrderScope, object>>;

export type OrderTotalsRange = { readonly from: PlainDate; readonly until: PlainDate } | null;

export const tradedOrdersWhere = (
	direction: Row<'orders'>['direction'],
	range: OrderTotalsRange,
	scope: OrderScope
) =>
	({
		...ordersIn[scope],
		direction: { eq: direction },
		voided: { eq: false },
		...(range === null ? {} : { ordered_on: { gte: range.from, lt: range.until } })
	}) as const;

export type OrderTotalsCount = { readonly count?: number | undefined };

export type OrderTotalsLines = {
	readonly rows: readonly {
		readonly key: {
			readonly unit: string;
			readonly currency: Row<'orders'>['currency'];
		};
		readonly sum?: {
			readonly quantity?: string | null | undefined;
			readonly total?: string | null | undefined;
		};
	}[];
};

/** What orders add up to: quantities in the unit shown (tonnes for kilograms), never added across units or currencies. */
export type OrderTotals = {
	readonly orders: number;
	readonly quantity: readonly { readonly unit: string; readonly quantity: string }[];
	readonly amount: readonly { readonly currency: string; readonly amount: string }[];
};

const sumFixed = (values: readonly string[], scale: number): string => {
	let total: ScaledDecimal = DECIMAL_ZERO;
	for (const value of values) total = addDecimal(total, parseDecimalUnsafe(value));
	return formatDecimalFixed(total, scale);
};

export const orderTotals = (
	orders: OrderTotalsCount,
	held: OrderTotalsLines,
	locale: string
): OrderTotals => {
	const lines = held.rows.map(({ key, sum }) => ({
		unit: displayUnit(key.unit, locale) || key.unit,
		currency: key.currency,
		quantity: qtyToDisplay(sum?.quantity, key.unit) ?? '0',
		amount: sum?.total ?? '0'
	}));
	const byUnit = new Map<string, string[]>();
	const byCurrency = new Map<string, string[]>();
	for (const line of lines) {
		const u = byUnit.get(line.unit);
		if (u) u.push(line.quantity);
		else byUnit.set(line.unit, [line.quantity]);
		const c = byCurrency.get(line.currency);
		if (c) c.push(line.amount);
		else byCurrency.set(line.currency, [line.amount]);
	}
	return {
		orders: orders.count ?? 0,
		quantity: [...byUnit].map(([unit, quantities]) => ({
			unit,
			quantity: sumFixed(quantities, 3)
		})),
		amount: [...byCurrency].map(([currency, amounts]) => ({
			currency,
			amount: sumFixed(amounts, currencyDigits(currency))
		}))
	};
};
