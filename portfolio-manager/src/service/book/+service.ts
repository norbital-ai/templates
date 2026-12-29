// Pure zero-runtime-dep portfolio book valuation, decimal formatting, and balance-sheet metrics service.
import {
	DECIMAL_ZERO,
	addDecimal,
	divDecimal,
	formatDecimalFixed,
	mulDecimal,
	parseDecimal,
	parseDecimalUnsafe,
	roundDecimal,
	subDecimal,
	type ScaledDecimal
} from '@norbital-ai/fuselage/pure';

export type D = ScaledDecimal;

export const ZERO: ScaledDecimal = { value: 0n, scale: 2 };
export const ONE: ScaledDecimal = { value: 1n, scale: 0 };
export const HUNDRED: ScaledDecimal = { value: 100n, scale: 0 };

const RATE_DIV_SCALE = 12;

export const dec = (value: string | number): ScaledDecimal =>
	parseDecimalUnsafe(typeof value === 'number' ? String(value) : value);

export const round2 = (d: ScaledDecimal): ScaledDecimal => roundDecimal(d, 2, 'half-from-zero');

const pct2 = (part: ScaledDecimal, total: ScaledDecimal): ScaledDecimal =>
	total.value <= 0n
		? DECIMAL_ZERO
		: (divDecimal(mulDecimal(part, HUNDRED), total, 2, 'half-from-zero') ?? DECIMAL_ZERO);

export const formatDecimal = (value: ScaledDecimal, scale = 2): string =>
	formatDecimalFixed(value, scale, 'half-from-zero');

export const formatNumberDecimal = (value: number, scale = 2): string =>
	formatDecimalFixed(parseDecimalUnsafe(String(value)), scale, 'half-from-zero');

export const formatMoneyAmount = (value: ScaledDecimal): string => {
	const fixed = formatDecimalFixed(value, 2, 'half-from-zero');
	const negative = fixed.startsWith('-');
	const unsigned = negative ? fixed.slice(1) : fixed;
	const dot = unsigned.indexOf('.');
	const intPart = dot < 0 ? unsigned : unsigned.slice(0, dot);
	const fracPart = dot < 0 ? '' : unsigned.slice(dot);
	const grouped = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
	return `${negative ? '-' : ''}${grouped}${fracPart}`;
};

export const roundNumber = (value: number, scale = 2): number => {
	if (!Number.isFinite(value)) return value;
	return Number(formatDecimalFixed(parseDecimalUnsafe(String(value)), scale, 'half-from-zero'));
};

export const isPosition = (row: { readonly asset_class: string }): boolean =>
	row.asset_class !== 'cash' && row.asset_class !== 'loan';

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
export type DateOfInstant = (instant: string) => string;

const utcDateOf: DateOfInstant = (instant) => instant.slice(0, 10);

const positiveRate = (rate: number | undefined): ScaledDecimal | null => {
	if (rate === undefined || !Number.isFinite(rate) || rate <= 0) return null;
	const parsed = parseDecimal(String(rate));
	return parsed !== undefined && parsed.value > 0n ? parsed : null;
};

export const statementRate = (row: Statement): ScaledDecimal | null => {
	if (row.fx_rate != null) {
		const fx = dec(row.fx_rate);
		if (fx.value > 0n) return fx;
	}
	const market = dec(row.market_value);
	if (market.value === 0n) return null;
	const implied = divDecimal(dec(row.value_base), market, RATE_DIV_SCALE, 'half-from-zero');
	return implied !== undefined && implied.value > 0n ? implied : null;
};

const statementMatchesBase = (row: Statement, base?: string): boolean => {
	if (base === undefined) return true;
	if (row.statement_base_currency != null) return row.statement_base_currency === base;
	return row.currency === base;
};

export const isQuoteBeforeStatement = (
	observedDate: string | null,
	priceDate: string | null
): boolean => {
	if (observedDate === null || priceDate === null) return false;
	return observedDate < priceDate;
};

export const valueLine = (
	row: Statement,
	quote: { readonly price: number; readonly currency: string } | null,
	rateOf: RateOf,
	base?: string,
	dateOf: DateOfInstant = utcDateOf
): { readonly value: ScaledDecimal; readonly unconverted: boolean } => {
	const rateFor = (code: string): ScaledDecimal | null =>
		base !== undefined && code === base ? ONE : positiveRate(rateOf(code));
	const matchesBase = statementMatchesBase(row, base);
	const own = rateFor(row.currency) ?? (matchesBase ? statementRate(row) : null);
	const accrued =
		row.accrued_interest === null || own === null
			? ZERO
			: mulDecimal(dec(row.accrued_interest), own);
	const quoted = quote === null ? null : rateFor(quote.currency);
	if (quote !== null && quoted !== null) {
		return {
			value: round2(
				addDecimal(mulDecimal(mulDecimal(dec(row.quantity), dec(quote.price)), quoted), accrued)
			),
			unconverted: false
		};
	}
	const observedAt = row.quote_basis?.observed_at ?? row.price_updated_at;
	if (
		row.live_value_base !== null &&
		row.price_updated_at !== null &&
		(base === undefined || row.quote_basis == null || row.quote_basis.base_currency === base) &&
		!isQuoteBeforeStatement(observedAt === null ? null : dateOf(observedAt), row.price_date)
	) {
		return { value: round2(dec(row.live_value_base)), unconverted: false };
	}
	if (own !== null) {
		return {
			value: round2(addDecimal(mulDecimal(dec(row.market_value), own), accrued)),
			unconverted: false
		};
	}
	if (matchesBase) {
		return { value: round2(dec(row.value_base)), unconverted: false };
	}
	return { value: ZERO, unconverted: true };
};

export const costInBase = (
	row: Statement,
	rateOf: RateOf = () => undefined,
	base?: string
): ScaledDecimal | null => {
	if (row.cost_value === null) return null;
	const local = dec(row.cost_value);
	if (base !== undefined && row.currency === base) return round2(local);
	const matchesBase = statementMatchesBase(row, base);
	const liveRate = positiveRate(rateOf(row.currency));
	const rate = matchesBase ? (statementRate(row) ?? liveRate) : liveRate;
	if (rate === null) return null;
	return round2(mulDecimal(local, rate));
};

export type PureBookLine = {
	readonly asset_class: string;
	readonly currency: string;
	readonly value: string;
	readonly unrealised_pl: string | null;
};

export type PureShare = {
	readonly label: string;
	readonly value: string;
	readonly weight: string;
};

export type PureMetrics = {
	readonly total_assets: string;
	readonly invested: string;
	readonly cash: string;
	readonly liabilities: string;
	readonly net_assets: string;
	readonly unrealised_pl: string | null;
	readonly allocation: readonly PureShare[];
	readonly exposure: readonly PureShare[];
};

export type BookLine = {
	readonly asset_class: string;
	readonly currency: string;
	readonly value: ScaledDecimal;
	readonly unrealised_pl: ScaledDecimal | null;
};

export type Share = {
	readonly label: string;
	readonly value: ScaledDecimal;
	readonly weight: ScaledDecimal;
};

export type Metrics = {
	readonly total_assets: ScaledDecimal;
	readonly invested: ScaledDecimal;
	readonly cash: ScaledDecimal;
	readonly liabilities: ScaledDecimal;
	readonly net_assets: ScaledDecimal;
	readonly unrealised_pl: ScaledDecimal | null;
	readonly allocation: readonly Share[];
	readonly exposure: readonly Share[];
};

export const computeMetricsKernel = (rows: readonly PureBookLine[]): PureMetrics => {
	let cash = ZERO;
	let invested = ZERO;
	let liabilities = ZERO;
	let unrealised = ZERO;
	let hasPositions = false;
	let hasUnrealised = false;
	const byClass = new Map<string, ScaledDecimal>();
	const byCurrency = new Map<string, ScaledDecimal>();

	for (const row of rows) {
		const value = round2(parseDecimalUnsafe(row.value));
		if (row.asset_class === 'loan') {
			liabilities = subDecimal(liabilities, value);
		} else {
			if (row.asset_class === 'cash') {
				cash = addDecimal(cash, value);
			} else {
				hasPositions = true;
				invested = addDecimal(invested, value);
				byClass.set(row.asset_class, addDecimal(byClass.get(row.asset_class) ?? ZERO, value));
			}
			byCurrency.set(row.currency, addDecimal(byCurrency.get(row.currency) ?? ZERO, value));
		}
		if (row.unrealised_pl !== null) {
			if (isPosition(row)) hasUnrealised = true;
			unrealised = addDecimal(unrealised, round2(parseDecimalUnsafe(row.unrealised_pl)));
		}
	}

	const total = addDecimal(cash, invested);
	const shares = (parts: Iterable<readonly [string, ScaledDecimal]>): readonly PureShare[] =>
		[...parts]
			.filter(([, value]) => value.value !== 0n)
			.sort((a, b) =>
				b[1].value > a[1].value
					? 1
					: b[1].value < a[1].value
						? -1
						: a[0] < b[0]
							? -1
							: a[0] > b[0]
								? 1
								: 0
			)
			.map(([label, value]) => ({
				label,
				value: formatDecimal(value, 2),
				weight: formatDecimal(pct2(value, total), 2)
			}));

	return {
		total_assets: formatDecimal(total, 2),
		invested: formatDecimal(invested, 2),
		cash: formatDecimal(cash, 2),
		liabilities: formatDecimal(liabilities, 2),
		net_assets: formatDecimal(subDecimal(total, liabilities), 2),
		unrealised_pl: hasPositions && !hasUnrealised ? null : formatDecimal(unrealised, 2),
		allocation: shares([['cash', cash] as const, ...byClass]),
		exposure: shares(byCurrency)
	};
};

export const computeMetrics = (rows: readonly BookLine[]): Metrics => {
	const pure = computeMetricsKernel(
		rows.map((r) => ({
			asset_class: r.asset_class,
			currency: r.currency,
			value: formatDecimal(r.value, 2),
			unrealised_pl: r.unrealised_pl === null ? null : formatDecimal(r.unrealised_pl, 2)
		}))
	);
	const mapShare = (s: PureShare): Share => ({
		label: s.label,
		value: dec(s.value),
		weight: dec(s.weight)
	});
	return {
		total_assets: dec(pure.total_assets),
		invested: dec(pure.invested),
		cash: dec(pure.cash),
		liabilities: dec(pure.liabilities),
		net_assets: dec(pure.net_assets),
		unrealised_pl: pure.unrealised_pl === null ? null : dec(pure.unrealised_pl),
		allocation: pure.allocation.map(mapShare),
		exposure: pure.exposure.map(mapShare)
	};
};
