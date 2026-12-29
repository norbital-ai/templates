// Pure zero-runtime-dep treasury arithmetic, calendar dates, FX lookup, day-count interest, and facility headroom service.
import {
	DECIMAL_ZERO,
	PlainDate,
	addDecimal,
	divDecimal,
	formatDecimalFixed,
	maxDecimal,
	mulDecimal,
	parseDecimalUnsafe,
	roundDecimal,
	subDecimal,
	type ScaledDecimal
} from '@norbital-ai/fuselage/pure';
import { PRODUCTS, type Product } from '../products/+service.ts';

export type { ScaledDecimal };
export type Rounding = 'nearest_cent' | 'down_to_cent';
export type DayBasis = 'actual_360' | 'actual_365';

export const RATE_ANCHOR = 'USD';
export const ZERO: ScaledDecimal = DECIMAL_ZERO;

export type FxRateRow = {
	readonly currency: string;
	readonly rate_date: string;
	readonly usd_per_unit: string;
};

export const decimal = (value: string | number): ScaledDecimal => parseDecimalUnsafe(String(value));

export function sum(values: Iterable<ScaledDecimal>): ScaledDecimal {
	let acc = DECIMAL_ZERO;
	for (const v of values) acc = addDecimal(acc, v);
	return acc;
}

const modeOf = (rounding: Rounding) => (rounding === 'down_to_cent' ? 'down' : 'half-from-zero');

export const text = (value: ScaledDecimal, scale = 2): string =>
	formatDecimalFixed(value, scale, 'half-from-zero');

export const ratio = (a: ScaledDecimal, b: ScaledDecimal, scale = 12): ScaledDecimal | null =>
	divDecimal(a, b, scale, 'half-from-zero') ?? null;

export const money = (value: ScaledDecimal, rounding: Rounding = 'nearest_cent'): ScaledDecimal =>
	roundDecimal(value, 2, modeOf(rounding));

export function formatMoney(
	d: ScaledDecimal,
	scale = 2,
	rounding: Rounding = 'nearest_cent'
): string {
	return formatDecimalFixed(d, scale, modeOf(rounding));
}

const divRound = (
	num: ScaledDecimal,
	den: bigint,
	targetScale: number,
	rounding: Rounding
): ScaledDecimal =>
	divDecimal(num, { value: den, scale: 0 }, targetScale, modeOf(rounding)) ?? DECIMAL_ZERO;

export function usdOn(currency: string, on: string, rates: readonly FxRateRow[]): string | null {
	if (currency === RATE_ANCHOR) return '1';
	let best: FxRateRow | undefined;
	for (const r of rates)
		if (
			r.currency === currency &&
			r.rate_date <= on &&
			(best === undefined || r.rate_date > best.rate_date)
		)
			best = r;
	return best && decimal(best.usd_per_unit).value > 0n ? best.usd_per_unit : null;
}

export const daysBetween = (from: string, to: string): number =>
	PlainDate.diffDays(PlainDate.unsafe(to), PlainDate.unsafe(from));

export const addDays = (date: string, days: number): PlainDate =>
	PlainDate.addDays(PlainDate.unsafe(date), days);

export const monthStart = (date: string): PlainDate => PlainDate.unsafe(`${date.slice(0, 7)}-01`);

export function monthEnd(date: string): PlainDate {
	const [y = 1970, m = 1] = date.slice(0, 7).split('-').map(Number);
	const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
	return PlainDate.unsafe(
		`${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`
	);
}

export function addMonths(date: string, months: number): PlainDate {
	const [y = 1970, m = 1] = date.slice(0, 7).split('-').map(Number);
	const total = y * 12 + (m - 1) + months;
	const nextYear = Math.floor(total / 12);
	const nextMonth = (total % 12) + 1;
	return PlainDate.unsafe(
		`${String(nextYear).padStart(4, '0')}-${String(nextMonth).padStart(2, '0')}-01`
	);
}

export const tenorDays = (start: string | null, due: string | null): number | null =>
	start === null || due === null ? null : daysBetween(start, due);

export function interest(
	principal: string | null,
	rate_pct: string | null,
	days: number | null,
	basis: DayBasis,
	rounding: Rounding = 'nearest_cent'
): string | null {
	if (principal === null || rate_pct === null || days === null) return null;
	const prod = mulDecimal(mulDecimal(decimal(principal), decimal(rate_pct)), decimal(days));
	const denom = BigInt(100 * (basis === 'actual_365' ? 365 : 360));
	return formatMoney(divRound(prod, denom, 2, rounding), 2, rounding);
}

export function accruedDays(start: string | null, due: string | null, as_of: string): number {
	if (start === null || due === null || as_of < start) return 0;
	return Math.min(daysBetween(start, as_of) + 1, daysBetween(start, due));
}

export type DrawdownStatus =
	'earmarked' | 'applied' | 'active' | 'settled' | 'cancelled' | 'unclear';
export type FeeStage = 'drawdown' | 'settlement';

export type PureLine = {
	readonly id: string;
	readonly status: DrawdownStatus;
	readonly product: Product;
	readonly amount_usd: string;
	readonly start_date: string | null;
	readonly due_date: string | null;
	readonly application_date: string | null;
	readonly settlement_date: string | null;
	readonly facility: string | null;
};

export type PureFacility<F extends string = string> = {
	readonly id: F;
	readonly name: string;
	readonly status: 'active' | 'expired';
	readonly limit: string;
	readonly bank: { readonly code: string } | null;
};

const OPEN_STATUS: readonly DrawdownStatus[] = ['applied', 'active'];
const usesLimitPure = (l: PureLine) =>
	OPEN_STATUS.includes(l.status) && PRODUCTS[l.product].uses_limit;

export const openAt = (l: PureLine, day: string): boolean => {
	const start = l.start_date ?? l.application_date;
	if (!['applied', 'active', 'settled'].includes(l.status) || start === null || start > day)
		return false;
	const repaid = l.settlement_date ?? l.due_date;
	return l.status !== 'settled' || (repaid !== null && repaid > day);
};

export function headroomKernel<IdT extends string>(
	facilities: readonly PureFacility<IdT>[],
	lines: readonly PureLine[],
	except?: string
) {
	return facilities
		.filter((f) => f.status === 'active' && decimal(f.limit).value > 0n)
		.map((f) => {
			const mine = lines.filter((l) => l.facility === f.id && l.id !== except);
			let used = DECIMAL_ZERO;
			for (const l of mine.filter(usesLimitPure)) used = addDecimal(used, decimal(l.amount_usd));
			let earmarked = DECIMAL_ZERO;
			for (const l of mine.filter((l) => l.status === 'earmarked'))
				earmarked = addDecimal(earmarked, decimal(l.amount_usd));
			const lim = decimal(f.limit);
			const available = subDecimal(subDecimal(lim, used), earmarked);
			return {
				facility: f.id,
				bank: f.bank?.code ?? '—',
				name: f.name,
				limit: f.limit,
				used: formatMoney(used),
				earmarked: formatMoney(earmarked),
				available: formatMoney(available)
			};
		});
}

export type PureFeeRow =
	| {
			readonly facility: string;
			readonly fee_type: string;
			readonly product: Product | null;
			readonly stage: FeeStage;
			readonly currency: string;
			readonly include_in_estimates: boolean;
			readonly method: 'flat';
			readonly amount: string;
	  }
	| {
			readonly facility: string;
			readonly fee_type: string;
			readonly product: Product | null;
			readonly stage: FeeStage;
			readonly currency: string;
			readonly include_in_estimates: boolean;
			readonly method: 'percent';
			readonly rate_pct: string;
			readonly minimum_amount: string | null;
			readonly minimum_currency: string;
	  };

export function feeAmountKernel(
	fee: PureFeeRow,
	amount_usd: string,
	on: string,
	rates: readonly FxRateRow[]
): string | null {
	if (fee.method === 'flat') {
		const fx = usdOn(fee.currency, on, rates);
		if (fx === null) return null;
		return formatMoney(mulDecimal(decimal(fee.amount), decimal(fx)));
	}
	const value = divRound(
		mulDecimal(decimal(amount_usd), decimal(fee.rate_pct)),
		100n,
		8,
		'nearest_cent'
	);
	if (fee.minimum_amount === null) return formatMoney(value);
	const minimumFx = usdOn(fee.minimum_currency, on, rates);
	if (minimumFx === null) return null;
	const minimum = mulDecimal(decimal(fee.minimum_amount), decimal(minimumFx));
	return formatMoney(maxDecimal(value, minimum));
}

export function fxStateKernel(
	status: 'proposal' | 'draft' | 'live',
	worked: { readonly ended: boolean },
	terms: { readonly ended_on: string | null },
	fixings: readonly { readonly fixing_date: string }[],
	today: string
): 'proposal' | 'draft' | 'live' | 'ended' | 'terminated' {
	if (status !== 'live') return status;
	if (worked.ended || (terms.ended_on !== null && terms.ended_on < today)) return 'terminated';
	return fixings.length > 0 && fixings.every((f) => f.fixing_date < today) ? 'ended' : 'live';
}
