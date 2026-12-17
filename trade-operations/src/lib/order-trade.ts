import type { PlainDate, Row } from '@norbital-ai/fuselage';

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

const text = { kind: 'text', optional: true } as const;
export const orderTrade = {
	kind: 'union',
	by: 'kind',
	arms: {
		domestic: {},
		foreign: {
			shipping_terms: { kind: 'enum', values: incoterms, optional: true },
			place_of_loading: text,
			place_of_delivery: text,
			shipping_mark: text,
			shipment: { kind: 'period', of: 'date', optional: true },
			other_terms: text
		}
	}
} as const;

export type OrderTrade = Row<'orders'>['trade'];

/** Document language derived from order type: domestic → Chinese, foreign → English. */
export const orderLocale = (trade: Pick<OrderTrade, 'kind'> | null | undefined): 'zh' | 'en' =>
	trade?.kind === 'foreign' ? 'en' : 'zh';

/**
 * The order's delivery date: top-level `estimated_delivery_date` first, falling back to a foreign
 * order's shipment range when present.
 */
export function deliveryOn(
	order:
		| {
				readonly estimated_delivery_date?: PlainDate | null | undefined;
				readonly trade?: OrderTrade | null | undefined;
		  }
		| null
		| undefined
): PlainDate | undefined {
	if (!order) return undefined;
	if (order.estimated_delivery_date) return order.estimated_delivery_date;
	if (order.trade?.kind === 'foreign')
		return order.trade.shipment?.to ?? order.trade.shipment?.from;
	return undefined;
}

/** Updates a foreign order's shipment window to end on `on`; domestic orders store the date on `orders.estimated_delivery_date`. */
export const dueOn = (trade: OrderTrade, on: PlainDate): OrderTrade =>
	trade.kind === 'domestic'
		? trade
		: {
				...trade,
				shipment: {
					from: trade.shipment?.from && trade.shipment.from < on ? trade.shipment.from : on,
					to: on
				}
			};

/** A warehouse's Kingdee-synced address, falling back to its name when Kingdee holds no address. */
export const warehousePlace = (
	warehouse: { readonly name?: string | null; readonly address?: string | null } | null | undefined
): string | null => {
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
