// Pure zero-runtime-dep delivery state machine and move-permission service.
import {
	DECIMAL_ZERO,
	cmpDecimal,
	parseDecimalUnsafe,
	type PlainDate,
	type ScaledDecimal
} from '@norbital-ai/fuselage/pure';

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
	readonly quantity: string | ScaledDecimal;
	readonly shipped: string | ScaledDecimal;
	readonly reserved: string | ScaledDecimal;
	readonly date: PlainDate | string | null;
	readonly held: boolean;
	readonly ended: boolean;
};

const toDecimal = (value: string | ScaledDecimal): ScaledDecimal =>
	typeof value === 'string' ? parseDecimalUnsafe(value) : value;

export const deliveryState = (
	{ quantity, shipped, reserved, date, held, ended }: DeliveryFacts,
	today: PlainDate | string
): DeliveryState => {
	const qty = toDecimal(quantity);
	const shp = toDecimal(shipped);
	const res = toDecimal(reserved);
	if (cmpDecimal(shp, DECIMAL_ZERO) > 0 && cmpDecimal(shp, qty) >= 0) return 'shipped';
	if (ended) return 'cancelled';
	if (date !== null && date < today) return 'passed';
	if (held) return 'waiting';
	// without a date nothing can be kept for it
	return date !== null && cmpDecimal(res, DECIMAL_ZERO) > 0 ? 'reserved' : 'open';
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
