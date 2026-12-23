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

const deposit = /预[付收]|[定订]金|\bdeposit\b|\bin advance\b|\bprepa(?:y|id|yment)\b/i;
const afterSigning = /合同签订\s*(\d+)\s*(?:个)?(?:工作)?[日天]内/;
const share = /(\d{1,3}(?:\.\d+)?)\s*[%％]/;
const tenThousands = /(\d+(?:\.\d+)?)\s*万/;
/**
 * What payment terms ask for before any goods go: all of it, a share of the order, a named sum, or a part nobody put a
 * figure on. `by` is when it falls due: so many `days` after the order's date where the terms name them (`null`: the
 * workspace's own), or by the day the goods are due.
 */
export type MoneyFirst = (
	| { readonly kind: 'all' }
	| { readonly kind: 'share'; readonly percent: number }
	| { readonly kind: 'sum'; readonly amount: number }
	| { readonly kind: 'part' }
) &
	({ readonly by: 'signing'; readonly days: number | null } | { readonly by: 'delivery' });
/**
 * What terms ask for before the goods; `null` where they ask for nothing first, or do not say how much. A deposit is due
 * after signing, and so is whatever the terms date from the signing; everything else before the goods is due with them.
 */
export function moneyFirst(terms: string): MoneyFirst | null {
	const signed = afterSigning.exec(terms);
	const days = signed ? Number(signed[1]) : null;
	const clauses = terms.split(/[，,；;]|\band\b/i);
	const asked = clauses.find((one) => deposit.test(one) || beforeGoods.test(one));
	if (asked === undefined) return days === null ? null : { kind: 'all', by: 'signing', days };
	const whole = paymentTiming(terms) === 'before_delivery';
	const percent = share.exec(asked);
	const sum = tenThousands.exec(asked);
	if (
		/全[款额]/.test(asked) ||
		Number(percent?.[1]) >= 100 ||
		(!percent && !sum && whole && (clauses.length === 1 || !deposit.test(asked)))
	)
		return days === null ? { kind: 'all', by: 'delivery' } : { kind: 'all', by: 'signing', days };
	const due = deposit.test(asked)
		? ({ by: 'signing', days } as const)
		: ({ by: 'delivery' } as const);
	if (percent) return { kind: 'share', percent: Number(percent[1]), ...due };
	if (sum) return { kind: 'sum', amount: Number(sum[1]) * 10_000, ...due };
	// a part with no figure is only known to be owed where the terms call it a deposit
	return due.by === 'signing' ? { kind: 'part', ...due } : null;
}
