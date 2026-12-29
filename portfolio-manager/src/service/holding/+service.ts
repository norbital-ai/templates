// Pure zero-runtime-dep holding field partition and statement valuation normalization service.
import {
	cmpDecimal,
	divDecimal,
	mulDecimal,
	subDecimal,
	type ScaledDecimal
} from '@norbital-ai/fuselage/pure';
import { ONE, ZERO, dec, formatDecimal, isPosition, round2 } from '../book/+service.ts';

export const OWNER_HOLDING_FIELDS = [
	'instrument',
	'symbol',
	'isin',
	'asset_class',
	'currency',
	'quantity',
	'avg_cost',
	'unit_price',
	'fx_rate',
	'cost_value',
	'market_value',
	'value_base',
	'unrealised_pl',
	'accrued_interest',
	'risk_rating',
	'price_date',
	'detail',
	'documents',
	'sources',
	'research_direction'
] as const;

export const AGENT_HOLDING_FIELDS = [
	'quote_basis',
	'live_price',
	'live_value_base',
	'live_change_pct',
	'price_updated_at',
	'volume_ratio',
	'movement',
	'change_1w_pct',
	'change_1m_pct',
	'change_1y_pct',
	'trend',
	'money_flow',
	'pressure',
	'rsi',
	'from_high_pct',
	'volatility_pct',
	'pnl_history',
	'research_summary',
	'research_at',
	'insights'
] as const;

export const WATCHED_HOLDING_FIELDS = [
	'symbol',
	'asset_class',
	'currency',
	'quantity',
	'avg_cost',
	'unit_price',
	'fx_rate',
	'cost_value',
	'market_value',
	'value_base',
	'unrealised_pl',
	'accrued_interest'
] as const;

const LIVE_RESET = {
	quote_basis: null,
	live_price: null,
	live_value_base: null,
	live_change_pct: null,
	price_updated_at: null,
	volume_ratio: null,
	movement: null
} as const;

const SIGNAL_RESET = {
	change_1w_pct: null,
	change_1m_pct: null,
	change_1y_pct: null,
	trend: null,
	money_flow: null,
	pressure: null,
	rsi: null,
	from_high_pct: null,
	volatility_pct: null
} as const;

const RATE_DIV_SCALE = 12;

export type HoldingFigures = {
	readonly symbol?: string | null | undefined;
	readonly asset_class?: string | null | undefined;
	readonly currency?: string | null | undefined;
	readonly quantity?: string | null | undefined;
	readonly avg_cost?: string | null | undefined;
	readonly unit_price?: string | null | undefined;
	readonly fx_rate?: string | null | undefined;
	readonly statement_base_currency?: string | null | undefined;
	readonly cost_value?: string | null | undefined;
	readonly market_value?: string | null | undefined;
	readonly value_base?: string | null | undefined;
	readonly unrealised_pl?: string | null | undefined;
	readonly accrued_interest?: string | null | undefined;
};

export type HoldingChange<S extends HoldingFigures = HoldingFigures> = {
	readonly before: HoldingFigures | null;
	readonly set: S;
	readonly after: HoldingFigures;
};

export type NormalizationResult =
	| {
			readonly ok: true;
			readonly patch: HoldingFigures & Readonly<Record<string, unknown>>;
	  }
	| {
			readonly ok: false;
			readonly reason: 'missing_rate' | 'invalid_rate';
	  };

export type HoldingBatchResult<S extends HoldingFigures> =
	| {
			readonly ok: true;
			readonly sets: readonly (S & HoldingFigures & Readonly<Record<string, unknown>>)[];
	  }
	| {
			readonly ok: false;
			readonly row: number;
			readonly reason: 'missing_rate' | 'invalid_rate';
	  };

const equalField = (a: string | null | undefined, b: string | null | undefined): boolean =>
	(a ?? null) === (b ?? null);

export const hasWatchedHoldingChange = (changes: readonly { readonly set: HoldingFigures }[]) =>
	changes.some(({ set }) => WATCHED_HOLDING_FIELDS.some((key) => set[key] !== undefined));

export const normalizeHolding = (
	{ before, set, after }: HoldingChange,
	base: string
): NormalizationResult => {
	const creating = before === null;
	const assetClass = after.asset_class ?? 'equity';
	const position = isPosition({ asset_class: assetClass });
	const sameCurrency = after.currency === base;
	const quantity = dec(after.quantity ?? '1');
	const product = (unit: string) => round2(mulDecimal(quantity, dec(unit)));

	if (!sameCurrency && set.fx_rate != null) {
		const fx = dec(set.fx_rate);
		if (fx.value <= 0n) return { ok: false, reason: 'invalid_rate' };
	}

	const heldMarket = before?.market_value != null ? dec(before.market_value) : ZERO;
	const sameStoredCurrency = !creating && before.currency === after.currency;
	const storedBaseMatches =
		before?.statement_base_currency == null || before.statement_base_currency === base;

	let rate: ScaledDecimal | null;
	let derivedFx: string | null = null;
	if (sameCurrency) {
		rate = ONE;
	} else if (set.fx_rate != null) {
		rate = dec(set.fx_rate);
	} else if (
		set.market_value != null &&
		set.value_base != null &&
		dec(set.market_value).value !== 0n
	) {
		const implied = divDecimal(
			dec(set.value_base),
			dec(set.market_value),
			RATE_DIV_SCALE,
			'half-from-zero'
		);
		if (implied === undefined || implied.value <= 0n) return { ok: false, reason: 'invalid_rate' };
		rate = implied;
		derivedFx = formatDecimal(implied, 6);
	} else if (
		!creating &&
		set.value_base != null &&
		set.market_value == null &&
		heldMarket.value !== 0n
	) {
		const implied = divDecimal(dec(set.value_base), heldMarket, RATE_DIV_SCALE, 'half-from-zero');
		if (implied === undefined || implied.value <= 0n) return { ok: false, reason: 'invalid_rate' };
		rate = implied;
		derivedFx = formatDecimal(implied, 6);
	} else if (
		after.fx_rate != null &&
		dec(after.fx_rate).value > 0n &&
		(creating || (sameStoredCurrency && storedBaseMatches))
	) {
		rate = dec(after.fx_rate);
	} else if (
		sameStoredCurrency &&
		storedBaseMatches &&
		before.value_base != null &&
		heldMarket.value !== 0n
	) {
		const implied = divDecimal(
			dec(before.value_base),
			heldMarket,
			RATE_DIV_SCALE,
			'half-from-zero'
		);
		rate = implied !== undefined && implied.value > 0n ? implied : null;
	} else {
		rate = null;
	}

	const sent = (...keys: (keyof HoldingFigures)[]) =>
		creating || keys.some((key) => set[key] !== undefined);

	let cost: ScaledDecimal | null = null;
	let costPatched = false;
	if (position) {
		if (set.cost_value !== undefined) {
			cost = set.cost_value === null ? null : dec(set.cost_value);
		} else if (after.avg_cost != null && sent('quantity', 'avg_cost', 'asset_class')) {
			cost = product(after.avg_cost);
			costPatched = true;
		} else if (after.cost_value != null) {
			cost = dec(after.cost_value);
		}
	}

	const statedBase = set.value_base != null ? dec(set.value_base) : null;
	let market: ScaledDecimal;
	if (set.market_value != null) {
		market = dec(set.market_value);
	} else if (position && after.unit_price != null && sent('quantity', 'unit_price')) {
		market = product(after.unit_price);
	} else if (
		statedBase !== null &&
		(creating || set.currency !== undefined || set.fx_rate !== undefined)
	) {
		if (rate === null) return { ok: false, reason: 'missing_rate' };
		const divided = divDecimal(statedBase, rate, RATE_DIV_SCALE, 'half-from-zero');
		if (divided === undefined) return { ok: false, reason: 'invalid_rate' };
		market = divided;
	} else if (sameCurrency && statedBase !== null) {
		market = statedBase;
	} else if (!creating && before.market_value != null) {
		market = heldMarket;
	} else {
		market = ZERO;
	}

	const marketChanged = creating || cmpDecimal(market, heldMarket) !== 0;

	let inBase: ScaledDecimal | null = statedBase;
	if (inBase === null && (marketChanged || sent('fx_rate', 'currency'))) {
		if (sameCurrency) {
			inBase = market;
		} else if (market.value === 0n) {
			inBase = ZERO;
		} else if (rate === null) {
			return { ok: false, reason: 'missing_rate' };
		} else {
			inBase = mulDecimal(market, rate);
		}
	}

	const patch: Record<string, unknown> = {
		statement_base_currency: base
	};

	if (sameCurrency) {
		if (after.fx_rate != null || set.fx_rate != null) patch.fx_rate = null;
	} else if (derivedFx !== null) {
		patch.fx_rate = derivedFx;
	} else if (set.fx_rate != null) {
		patch.fx_rate = formatDecimal(dec(set.fx_rate), 6);
	}

	if (!position) {
		if (after.avg_cost != null || set.avg_cost != null) patch.avg_cost = null;
		if (after.unit_price != null || set.unit_price != null) patch.unit_price = null;
		if (after.cost_value != null || set.cost_value != null) patch.cost_value = null;
		if (after.unrealised_pl != null || set.unrealised_pl != null) patch.unrealised_pl = null;
	} else {
		if (costPatched && cost !== null) patch.cost_value = formatDecimal(cost, 2);
		const recalcPl =
			set.unrealised_pl === undefined &&
			(marketChanged ||
				costPatched ||
				set.cost_value !== undefined ||
				set.asset_class !== undefined);
		if (recalcPl && cost !== null) {
			patch.unrealised_pl = formatDecimal(subDecimal(market, cost), 2);
		}
	}

	if (marketChanged || set.market_value !== undefined)
		patch.market_value = formatDecimal(market, 2);
	if (inBase !== null) patch.value_base = formatDecimal(inBase, 2);

	if (!creating) {
		const symbolChanged = !equalField(before.symbol, after.symbol);
		const valuationInputsChanged =
			symbolChanged ||
			!equalField(before.currency, after.currency) ||
			!equalField(before.quantity, after.quantity) ||
			!equalField(before.asset_class, after.asset_class) ||
			!equalField(before.accrued_interest, after.accrued_interest) ||
			marketChanged ||
			set.value_base !== undefined;
		if (valuationInputsChanged) Object.assign(patch, LIVE_RESET);
		if (symbolChanged) Object.assign(patch, SIGNAL_RESET);
	}

	return { ok: true, patch };
};

export const evaluateHoldingBatch = <S extends HoldingFigures>(
	changes: readonly HoldingChange<S>[],
	base: string
): HoldingBatchResult<S> => {
	const sets: (S & HoldingFigures & Readonly<Record<string, unknown>>)[] = [];
	for (const [row, change] of changes.entries()) {
		const result = normalizeHolding(change, base);
		if (!result.ok) return { ok: false, row, reason: result.reason };
		sets.push({ ...change.set, ...result.patch });
	}
	return { ok: true, sets };
};
