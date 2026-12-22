import { PlainDate } from '@norbital-ai/fuselage';
import { DateTime } from 'effect';

/** The last day an order's offer stands: its date plus whole calendar months, never past the end of the month reached. */
export const validUntil = (ordered_on: PlainDate, months: number) =>
	PlainDate.unsafe(
		DateTime.formatIsoDateUtc(DateTime.add(DateTime.makeUnsafe(ordered_on), { months }))
	);

const beforeGoods =
	/款到(?:发货|自提|提货|送|卸货|放货|交货)|货到?前|自提前|预[收付]全款|\b(?:before|prior to) (?:the )?(?:shipment|shipping|delivery|dispatch|loading|release|arrival|et[ad])\b|\bin advance\b/i;
const afterGoods =
	/货到(?!前)|票到|月结|月底|(?:货|自提|票|[日天])后|信用证|\bl\/?c\b|\bafter\b|\d[ -]?days?\b(?! (?:before|prior))/i;
/** `30% in advance`, on its own, leaves the rest unsaid. */
const part = /(?<!\d)\d{1,2} ?%/;
/**
 * Whether payment terms ask for all the money before the goods. The last clause says when the last of it is due; anything
 * unclear is `after_delivery`, whose contract wording refers to the payment terms and so holds for any of them.
 */
export function paymentTiming(terms: string): 'before_delivery' | 'after_delivery' {
	const clauses = terms.split(/[，,；;]|\band\b/i);
	const last = clauses.at(-1) ?? '';
	return beforeGoods.test(last) &&
		!afterGoods.test(terms) &&
		!(clauses.length === 1 && part.test(last))
		? 'before_delivery'
		: 'after_delivery';
}
