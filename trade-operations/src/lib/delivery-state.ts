// Where a delivery stands, and what may be done with goods for it there. The projection, the buttons, the checks of a
// write and the past days all ask here. Whether goods will be there is no state: the projection answers that.
import type { PlainDate } from '@norbital-ai/fuselage';
import { BigDecimal } from 'effect';

export type DeliveryState =
	/** An approval holds a change of it: it counts as it stands approved, and nothing is done with it until that is decided. */
	| 'waiting'
	| 'open'
	/** Goods in stock in its region are reserved for all or part of it. */
	| 'reserved'
	/** Its date is before today and not all of it has left: it counts for nothing until it has a new date. */
	| 'passed'
	| 'shipped'
	/** Its line or order is closed, voided or put away. */
	| 'cancelled';
export type DeliveryFacts = {
	readonly quantity: BigDecimal.BigDecimal;
	readonly shipped: BigDecimal.BigDecimal;
	readonly reserved: BigDecimal.BigDecimal;
	readonly date: PlainDate | null;
	readonly held: boolean;
	readonly ended: boolean;
};
export const deliveryState = (
	{ quantity, shipped, reserved, date, held, ended }: DeliveryFacts,
	today: PlainDate
): DeliveryState => {
	if (BigDecimal.isPositive(shipped) && !BigDecimal.isLessThan(shipped, quantity)) return 'shipped';
	if (ended) return 'cancelled';
	if (date !== null && date < today) return 'passed';
	if (held) return 'waiting';
	// without a date nothing can be kept for it
	return date !== null && BigDecimal.isPositive(reserved) ? 'reserved' : 'open';
};

/** What may be done about goods for a delivery. `reserve` takes more from stock, `receive` takes what another gives. */
export type DeliveryMove = 'reserve' | 'receive' | 'release' | 'give';
/** Every move each state allows. What is not listed is refused: a new date comes first, or the approval. */
export const deliveryMoves: Readonly<Record<DeliveryState, readonly DeliveryMove[]>> = {
	waiting: [],
	open: ['reserve', 'receive'],
	reserved: ['reserve', 'receive', 'release', 'give'],
	passed: [],
	shipped: [],
	cancelled: []
};
