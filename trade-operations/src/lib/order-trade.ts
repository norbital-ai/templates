import type { Row } from '@norbital-ai/fuselage';
import { workspaceCurrency } from './workspace-defaults.js';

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
