// One ordered line and how far it has got: the same shape for a sale and a purchase, for the listing a report exports.
// Net is without tax, total is with it.
import { BigDecimal } from 'effect';
import { Decimal, type Id, type PlainDate } from '@norbital-ai/fuselage';
import { type PurchasePaymentStatus } from '../purchase-listing.js';
import { displayUnit, qtyToDisplay, shownPrice } from '../unit-display.js';

export type TradeLine = {
	readonly $id: string;
	readonly order: Id<'orders'> | null;
	readonly order_number: string;
	readonly ordered_on: PlainDate;
	/** The customer sold to, or the supplier bought from. */
	readonly party_name: string;
	readonly related_party: boolean;
	/** The salesperson or the buyer. */
	readonly staff_name: string;
	readonly model: string;
	readonly product_category: string | null;
	readonly unit: string;
	readonly quantity: string;
	readonly currency: string;
	readonly net: string | null;
	readonly tax: string | null;
	readonly total: string | null;
	/** How much was delivered or received, and when last. */
	readonly moved_qty: string | null;
	readonly unmoved_qty: string | null;
	readonly moved_on: PlainDate | null;
	readonly invoice_numbers: string;
	readonly invoiced_on: PlainDate | null;
	/** Its invoices, with tax, and what was paid of them. */
	readonly billed_currency: string;
	readonly invoiced: string | null;
	readonly paid: string | null;
	readonly unpaid: string | null;
	readonly terms: string | null;
	readonly due_on: PlainDate | null;
	readonly payment: PurchasePaymentStatus | null;
	readonly paid_on: PlainDate | null;
	readonly note: string | null;
	/** What a purchase paid at the border, in `billed_currency`. */
	readonly duty: string | null;
	readonly import_vat: string | null;
};

export const decimal = (value: string | null | undefined) =>
	value ? BigDecimal.fromStringUnsafe(value) : BigDecimal.fromBigInt(0n);
/** The net amount of one unit; `null` without an amount, or for no goods at all. */
const unitPrice = (net: string | null, quantity: string) =>
	net === null || BigDecimal.isZero(decimal(quantity))
		? null
		: Decimal.text(BigDecimal.divideUnsafe(decimal(net), decimal(quantity)), 8);

/** A line in the unit people read (tonnes for kilograms), with its price for one of them. */
export const shownLine = (line: TradeLine, locale: string) => {
	const inUnit = (quantity: string | null) => qtyToDisplay(quantity, line.unit);
	return {
		...line,
		quantity: inUnit(line.quantity) ?? line.quantity,
		moved_qty: inUnit(line.moved_qty),
		unmoved_qty: inUnit(line.unmoved_qty),
		unit: displayUnit(line.unit, locale) || line.unit,
		price: shownPrice(unitPrice(line.net, line.quantity), line.unit, line.currency)
	};
};
export type ShownTradeLine = ReturnType<typeof shownLine>;
