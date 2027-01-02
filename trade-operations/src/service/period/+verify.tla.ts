// Direct-import formal verification of `./+service.ts` (period arithmetic, month clamping, payment terms parsing).
import { PlainDate } from '@norbital-ai/fuselage/pure';
import {
	endOfMonth,
	firstOfMonth,
	moneyFirst,
	paymentTiming,
	periodRange,
	shiftPeriod,
	stepRange,
	switchPeriodStep,
	validUntil,
	type PeriodStep
} from './+service.ts';

type AnchorDay = '2024-01-31' | '2025-01-31' | '2026-06-15';
type TermKind = 'advance_full' | 'deposit_30' | 'net_30' | 'signed_sum';

let step: 'all' | 'range' | PeriodStep = 'month';
let anchor: AnchorDay = '2026-06-15';
let termKind: TermKind = 'advance_full';

export function setPeriodCase(s: 'all' | 'range' | PeriodStep, d: AnchorDay) {
	step = s;
	anchor = d;
}

export function setTermCase(t: TermKind) {
	termKind = t;
}

/** Step & custom ranges are contiguous, non-empty, clear stale dates on `all`, and round-trip under shiftPeriod(+1/-1). */
export function periodRangesAndShiftsInvertible() {
	const day = PlainDate.unsafe(anchor);
	const cleared = switchPeriodStep({ step: 'month', on: day }, 'all', day);
	if (cleared.step !== 'all' || cleared.on !== null || cleared.to !== null) return false;
	const reopened = switchPeriodStep(cleared, 'month', day);
	if (reopened.step !== 'month' || reopened.on !== null) return false;
	if (step === 'all') {
		const pr = periodRange({ step: 'all', on: day }, day);
		return pr === null && shiftPeriod({ step: 'all', on: null }, day, 1).step === 'all';
	}
	if (step === 'range') {
		const end = PlainDate.addDays(day, 6);
		// Inverted bounds normalize cleanly to [day, end]
		const inverted = periodRange({ step: 'range', on: end, to: day }, day);
		if (inverted === null || inverted.from !== day || inverted.until !== PlainDate.addDays(end, 1))
			return false;
		const seeded = switchPeriodStep({ step: 'all', on: null }, 'range', day);
		if (seeded.step !== 'range' || seeded.on !== firstOfMonth(day) || seeded.to !== day)
			return false;
		const next = shiftPeriod({ step: 'range', on: day, to: end }, day, 1);
		const back = shiftPeriod(next, day, -1);
		const backRange = periodRange(back, day);
		return (
			backRange !== null && backRange.from === day && backRange.until === PlainDate.addDays(end, 1)
		);
	}
	const pr = periodRange({ step, on: day }, day);
	const r = stepRange(step, day);
	if (pr === null || pr.from !== r.from || pr.until !== r.until) return false;
	if (!(r.from <= day && day < r.until)) return false;
	const next = shiftPeriod({ step, on: day }, day, 1);
	const back = shiftPeriod(next, day, -1);
	const backRange = periodRange(back, day);
	if (backRange === null || backRange.from !== r.from || backRange.until !== r.until) return false;
	const fom = firstOfMonth(day);
	const eom = endOfMonth(day);
	if (fom > day || day > eom || PlainDate.addDays(eom, 1) !== firstOfMonth(day, 1)) return false;
	const valid = validUntil(day, 1);
	if (anchor === '2024-01-31') return valid === PlainDate.unsafe('2024-02-29');
	if (anchor === '2025-01-31') return valid === PlainDate.unsafe('2025-02-28');
	return valid === PlainDate.unsafe('2026-07-15');
}

/** Payment timing and money-first classification distinguish full advance, deposits, and post-delivery terms. */
export function paymentTermsClassificationSound() {
	switch (termKind) {
		case 'advance_full': {
			const t = '款到发货';
			const mf = moneyFirst(t);
			return paymentTiming(t) === 'before_delivery' && mf?.kind === 'all' && mf.by === 'delivery';
		}
		case 'deposit_30': {
			const t = '30% in advance, balance after delivery';
			const mf = moneyFirst(t);
			return (
				paymentTiming(t) === 'after_delivery' &&
				mf?.kind === 'share' &&
				mf.percent === 30 &&
				mf.by === 'signing'
			);
		}
		case 'net_30': {
			const t = '货到30天月结';
			return paymentTiming(t) === 'after_delivery' && moneyFirst(t) === null;
		}
		case 'signed_sum': {
			const t = '合同签订5日内预付10万，余款货到付清';
			const mf = moneyFirst(t);
			return (
				paymentTiming(t) === 'after_delivery' &&
				mf?.kind === 'sum' &&
				mf.amount === 100_000 &&
				mf.by === 'signing' &&
				mf.days === 5
			);
		}
	}
}
