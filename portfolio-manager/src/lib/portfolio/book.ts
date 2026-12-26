import { BigDecimal } from 'effect';
import { HUNDRED, ONE, ZERO, dec, roundDecimal, zonedDateOf, type D } from './format.ts';

export type Statement = {
	readonly currency: string;
	readonly quantity: string;
	readonly value_base: string;
	readonly market_value: string;
	readonly fx_rate?: string | null;
	readonly statement_base_currency?: string | null;
	readonly cost_value: string | null;
	readonly accrued_interest: string | null;
	readonly price_date: string | null;
	readonly live_value_base: string | null;
	readonly price_updated_at: string | null;
	readonly quote_basis?: {
		readonly observed_at?: string | null;
		readonly base_currency: string;
	} | null;
};

export type RateOf = (currency: string) => number | undefined;

const positiveRate = (rate: number | undefined): D | null =>
	rate !== undefined && Number.isFinite(rate) && rate > 0
		? BigDecimal.fromNumberUnsafe(rate)
		: null;

export const statementRate = (row: Statement): D | null => {
	if (row.fx_rate != null) {
		const fx = dec(row.fx_rate);
		if (BigDecimal.isPositive(fx)) return fx;
	}
	const market = dec(row.market_value);
	if (BigDecimal.isZero(market)) return null;
	const implied = BigDecimal.divideUnsafe(dec(row.value_base), market);
	return BigDecimal.isPositive(implied) ? implied : null;
};

const statementMatchesBase = (row: Statement, base?: string): boolean => {
	if (base === undefined) return true;
	if (row.statement_base_currency != null) return row.statement_base_currency === base;
	return row.currency === base;
};

export const isQuoteBeforeStatement = (
	observedAt: string | null,
	priceDate: string | null,
	tz: string
): boolean => {
	if (observedAt === null || priceDate === null) return false;
	return zonedDateOf(observedAt, tz) < priceDate;
};

export const valueLine = (
	row: Statement,
	quote: { readonly price: number; readonly currency: string } | null,
	rateOf: RateOf,
	base?: string,
	tz = 'UTC'
): { readonly value: D; readonly unconverted: boolean } => {
	const rateFor = (code: string): D | null =>
		base !== undefined && code === base ? ONE : positiveRate(rateOf(code));
	const matchesBase = statementMatchesBase(row, base);
	const own = rateFor(row.currency) ?? (matchesBase ? statementRate(row) : null);
	const accrued =
		row.accrued_interest === null || own === null
			? ZERO
			: BigDecimal.multiply(dec(row.accrued_interest), own);
	const quoted = quote === null ? null : rateFor(quote.currency);
	if (quote !== null && quoted !== null) {
		return {
			value: roundDecimal(
				BigDecimal.sum(
					BigDecimal.multiply(
						BigDecimal.multiply(dec(row.quantity), BigDecimal.fromNumberUnsafe(quote.price)),
						quoted
					),
					accrued
				),
				2
			),
			unconverted: false
		};
	}
	if (
		row.live_value_base !== null &&
		row.price_updated_at !== null &&
		(base === undefined || row.quote_basis == null || row.quote_basis.base_currency === base) &&
		!isQuoteBeforeStatement(
			row.quote_basis?.observed_at ?? row.price_updated_at,
			row.price_date,
			tz
		)
	) {
		return { value: roundDecimal(dec(row.live_value_base), 2), unconverted: false };
	}
	if (own !== null) {
		return {
			value: roundDecimal(
				BigDecimal.sum(BigDecimal.multiply(dec(row.market_value), own), accrued),
				2
			),
			unconverted: false
		};
	}
	if (matchesBase) {
		return { value: roundDecimal(dec(row.value_base), 2), unconverted: false };
	}
	return { value: ZERO, unconverted: true };
};

export const lineValue = (
	row: Statement,
	quote: { readonly price: number; readonly currency: string } | null,
	rateOf: RateOf,
	base?: string,
	tz = 'UTC'
): D => valueLine(row, quote, rateOf, base, tz).value;

export const costInBase = (
	row: Statement,
	rateOf: RateOf = () => undefined,
	base?: string
): D | null => {
	if (row.cost_value === null) return null;
	const local = dec(row.cost_value);
	if (base !== undefined && row.currency === base) return roundDecimal(local, 2);
	const matchesBase = statementMatchesBase(row, base);
	const liveRate = positiveRate(rateOf(row.currency));
	const rate = matchesBase ? (statementRate(row) ?? liveRate) : liveRate;
	if (rate === null) return null;
	return roundDecimal(BigDecimal.multiply(local, rate), 2);
};

export const isPosition = (row: { readonly asset_class: string }): boolean =>
	row.asset_class !== 'cash' && row.asset_class !== 'loan';

export type BookLine = {
	readonly asset_class: string;
	readonly currency: string;
	readonly value: D;
	readonly unrealised_pl: D | null;
};

export type Share = { readonly label: string; readonly value: D; readonly weight: D };

export type Metrics = {
	readonly total_assets: D;
	readonly invested: D;
	readonly cash: D;
	readonly liabilities: D;
	readonly net_assets: D;
	readonly unrealised_pl: D | null;
	readonly allocation: readonly Share[];
	readonly exposure: readonly Share[];
};

export const computeMetrics = (rows: readonly BookLine[]): Metrics => {
	let cash = ZERO;
	let invested = ZERO;
	let liabilities = ZERO;
	let unrealised = ZERO;
	let hasPositions = false;
	let hasUnrealised = false;
	const byClass = new Map<string, D>();
	const byCurrency = new Map<string, D>();

	for (const row of rows) {
		const value = roundDecimal(row.value, 2);
		if (row.asset_class === 'loan') {
			liabilities = BigDecimal.subtract(liabilities, value);
		} else {
			if (row.asset_class === 'cash') {
				cash = BigDecimal.sum(cash, value);
			} else {
				hasPositions = true;
				invested = BigDecimal.sum(invested, value);
				byClass.set(row.asset_class, BigDecimal.sum(byClass.get(row.asset_class) ?? ZERO, value));
			}
			byCurrency.set(row.currency, BigDecimal.sum(byCurrency.get(row.currency) ?? ZERO, value));
		}
		if (row.unrealised_pl !== null) {
			if (isPosition(row)) hasUnrealised = true;
			unrealised = BigDecimal.sum(unrealised, roundDecimal(row.unrealised_pl, 2));
		}
	}

	const total = BigDecimal.sum(cash, invested);
	const shares = (parts: Iterable<readonly [string, D]>): readonly Share[] =>
		[...parts]
			.filter(([, value]) => !BigDecimal.isZero(value))
			.map(([label, value]) => ({
				label,
				value: roundDecimal(value, 2),
				weight: BigDecimal.isPositive(total)
					? roundDecimal(BigDecimal.divideUnsafe(BigDecimal.multiply(value, HUNDRED), total), 2)
					: ZERO
			}))
			.sort((a, b) => BigDecimal.Order(b.value, a.value) || a.label.localeCompare(b.label));

	return {
		total_assets: roundDecimal(total, 2),
		invested: roundDecimal(invested, 2),
		cash: roundDecimal(cash, 2),
		liabilities: roundDecimal(liabilities, 2),
		net_assets: roundDecimal(BigDecimal.subtract(total, liabilities), 2),
		unrealised_pl: hasPositions && !hasUnrealised ? null : roundDecimal(unrealised, 2),
		allocation: shares([['cash', cash] as const, ...byClass]),
		exposure: shares(byCurrency)
	};
};
