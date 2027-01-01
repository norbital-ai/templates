// Pure zero-runtime-dep calendar periods, history cutoffs, workspace defaults, and contract payment terms.
import { PlainDate } from '@norbital-ai/fuselage/pure';

/** The first day the account-wide reports cover: invoices, purchases and settlements. Every order is kept, older ones too. */
export const historyFrom = '2025-01-01';
/** The earliest day a balance can be told as at: the one before. */
export const earliestCutoff = '2024-12-31';
/** `historyFrom` as Kingdee's SQL takes it. */
export const historyFromSql = historyFrom.replaceAll('-', '');

/** Authoring defaults shared by the workspace, new orders and empty price books. */
export const workspaceCurrency = 'SGD';
export const documentLanguages = ['en', 'zh'] as const;
/** How many months after its date an order's offer stands, until an administrator sets otherwise. */
export const DEFAULT_VALIDITY_MONTHS = 3;
/** What the daily checks look for until an administrator sets otherwise, in days. */
export const DEFAULT_CHECKS = {
	remind_days: 14,
	delivery_order_days: 3,
	unfulfilled_so_days: 3,
	unfulfilled_po_days: 3,
	reservation_release_days: 1,
	prepayment_days: 3,
	old_stock_days: [90, 180],
	overdue_days: [0, 30, 60, 90]
} as const;

const daysInMonth = (year: number, month: number): number => {
	if (month === 2) return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0 ? 29 : 28;
	return month === 4 || month === 6 || month === 9 || month === 11 ? 30 : 31;
};

const addCalendarMonths = (date: PlainDate, months: number): PlainDate => {
	const y0 = Number(date.slice(0, 4));
	const m0 = Number(date.slice(5, 7));
	const d0 = Number(date.slice(8, 10));
	const total = y0 * 12 + (m0 - 1) + months;
	const year = Math.floor(total / 12);
	const month = (((total % 12) + 12) % 12) + 1;
	const day = Math.min(d0, daysInMonth(year, month));
	return PlainDate.unsafe(
		`${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
	);
};

/** The first day of `day`'s month, or of the month `shift` months from it. */
export const firstOfMonth = (day: PlainDate, shift = 0): PlainDate =>
	addCalendarMonths(PlainDate.unsafe(`${day.slice(0, 7)}-01`), shift);

/** The last calendar day of `day`'s month. */
export const endOfMonth = (day: PlainDate): PlainDate => {
	const year = Number(day.slice(0, 4));
	const month = Number(day.slice(5, 7));
	return PlainDate.unsafe(
		`${day.slice(0, 7)}-${String(daysInMonth(year, month)).padStart(2, '0')}`
	);
};

const monday = (day: PlainDate): PlainDate =>
	PlainDate.addDays(day, -((new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7));

const dayDiff = (from: PlainDate, to: PlainDate): number =>
	Math.round(
		(new Date(`${to}T00:00:00Z`).getTime() - new Date(`${from}T00:00:00Z`).getTime()) / 86_400_000
	);

/** How long a period is: a list or report steps through its days by one of these. */
export const steps = ['day', 'week', 'month', 'year'] as const;
export type PeriodStep = (typeof steps)[number];

/** The first day of the step holding `on`, and the day after its last. */
export function stepRange(step: PeriodStep, on: PlainDate) {
	switch (step) {
		case 'day':
			return { from: on, until: PlainDate.addDays(on, 1) };
		case 'week':
			return { from: monday(on), until: PlainDate.addDays(monday(on), 7) };
		case 'month':
			return { from: firstOfMonth(on), until: firstOfMonth(on, 1) };
		case 'year':
			return {
				from: PlainDate.unsafe(`${on.slice(0, 4)}-01-01`),
				until: PlainDate.unsafe(`${Number(on.slice(0, 4)) + 1}-01-01`)
			};
	}
}

/** What a period is chosen by: every day, a calendar step, or an inclusive custom date range. */
export const periodSteps = ['all', ...steps, 'range'] as const;
export type Period = {
	readonly step: (typeof periodSteps)[number];
	readonly on: PlainDate | null;
	/** Inclusive end date when `step === 'range'`; ignored otherwise. */
	readonly to?: PlainDate | null | undefined;
};

/** The period's first day and the day after its last; `null` for every day. */
export function periodRange({ step, on, to }: Period, today: PlainDate) {
	if (step === 'all') return null;
	if (step === 'range') {
		const a = on ?? today;
		const b = to ?? a;
		const lo = a <= b ? a : b;
		const hi = a <= b ? b : a;
		return { from: lo, until: PlainDate.addDays(hi, 1) };
	}
	return stepRange(step, on ?? today);
}

/** Transitions `period` to a new step: clearing to `all` drops any stale date, and switching to `range` seeds an inclusive span. */
export function switchPeriodStep(period: Period, step: Period['step'], today: PlainDate): Period {
	if (step === 'all') return { step: 'all', on: null, to: null };
	if (step === 'range') {
		if (period.step === 'range') {
			const start = period.on ?? today;
			return { step: 'range', on: start, to: period.to ?? start };
		}
		const held = periodRange(period, today);
		if (held !== null)
			return { step: 'range', on: held.from, to: PlainDate.addDays(held.until, -1) };
		return { step: 'range', on: firstOfMonth(today), to: today };
	}
	return { step, on: period.step === 'all' ? null : period.on, to: null };
}

/** The period before (`-1`) or after (`1`): the one holding the day before its first, or the day after its last. */
export function shiftPeriod(period: Period, today: PlainDate, by: -1 | 1): Period {
	if (period.step === 'all') return period;
	if (period.step === 'range') {
		const held = periodRange(period, today);
		if (held === null) return period;
		const last = PlainDate.addDays(held.until, -1);
		const span = dayDiff(held.from, last) + 1;
		return {
			step: 'range',
			on: PlainDate.addDays(held.from, span * by),
			to: PlainDate.addDays(last, span * by)
		};
	}
	const held = stepRange(period.step, period.on ?? today);
	return {
		step: period.step,
		on: by < 0 ? stepRange(period.step, PlainDate.addDays(held.from, -1)).from : held.until,
		to: null
	};
}

/** The last day an order's offer stands: its date plus whole calendar months, never past the end of the month reached. */
export const validUntil = (ordered_on: PlainDate, months: number): PlainDate =>
	addCalendarMonths(ordered_on, months);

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
	return due.by === 'signing' ? { kind: 'part', ...due } : null;
}
