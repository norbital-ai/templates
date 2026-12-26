import { BigDecimal } from 'effect';
import type { WriteCtx } from '@norbital-ai/fuselage';
import { isPosition } from '../../../lib/portfolio/book.ts';
import { ONE, ZERO, dec, formatDecimal } from '../../../lib/portfolio/format.ts';

const WATCHED_FIELDS = [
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

const equalField = (a: string | null | undefined, b: string | null | undefined): boolean =>
	(a ?? null) === (b ?? null);

export const normalizeHolding = (
	{ before, set, after }: HoldingChange,
	base: string
): NormalizationResult => {
	const creating = before === null;
	const assetClass = after.asset_class ?? 'equity';
	const position = isPosition({ asset_class: assetClass });
	const sameCurrency = after.currency === base;
	const quantity = dec(after.quantity ?? '1');
	const product = (unit: string) => dec(formatDecimal(BigDecimal.multiply(quantity, dec(unit)), 2));

	if (!sameCurrency && set.fx_rate != null) {
		const fx = dec(set.fx_rate);
		if (!BigDecimal.isPositive(fx)) return { ok: false, reason: 'invalid_rate' };
	}

	const heldMarket = before?.market_value != null ? dec(before.market_value) : ZERO;
	const sameStoredCurrency = !creating && before.currency === after.currency;
	const storedBaseMatches =
		before?.statement_base_currency == null || before.statement_base_currency === base;

	let rate: BigDecimal.BigDecimal | null;
	let derivedFx: string | null = null;
	if (sameCurrency) {
		rate = ONE;
	} else if (set.fx_rate != null) {
		rate = dec(set.fx_rate);
	} else if (
		set.market_value != null &&
		set.value_base != null &&
		!BigDecimal.isZero(dec(set.market_value))
	) {
		const implied = BigDecimal.divideUnsafe(dec(set.value_base), dec(set.market_value));
		if (!BigDecimal.isPositive(implied)) return { ok: false, reason: 'invalid_rate' };
		rate = implied;
		derivedFx = formatDecimal(implied, 6);
	} else if (
		!creating &&
		set.value_base != null &&
		set.market_value == null &&
		!BigDecimal.isZero(heldMarket)
	) {
		const implied = BigDecimal.divideUnsafe(dec(set.value_base), heldMarket);
		if (!BigDecimal.isPositive(implied)) return { ok: false, reason: 'invalid_rate' };
		rate = implied;
		derivedFx = formatDecimal(implied, 6);
	} else if (
		after.fx_rate != null &&
		BigDecimal.isPositive(dec(after.fx_rate)) &&
		(creating || (sameStoredCurrency && storedBaseMatches))
	) {
		rate = dec(after.fx_rate);
	} else if (
		sameStoredCurrency &&
		storedBaseMatches &&
		before.value_base != null &&
		!BigDecimal.isZero(heldMarket)
	) {
		const implied = BigDecimal.divideUnsafe(dec(before.value_base), heldMarket);
		rate = BigDecimal.isPositive(implied) ? implied : null;
	} else {
		rate = null;
	}

	const sent = (...keys: (keyof HoldingFigures)[]) =>
		creating || keys.some((key) => set[key] !== undefined);

	let cost: BigDecimal.BigDecimal | null = null;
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
	let market: BigDecimal.BigDecimal;
	if (set.market_value != null) {
		market = dec(set.market_value);
	} else if (position && after.unit_price != null && sent('quantity', 'unit_price')) {
		market = product(after.unit_price);
	} else if (
		statedBase !== null &&
		(creating || set.currency !== undefined || set.fx_rate !== undefined)
	) {
		if (rate === null) return { ok: false, reason: 'missing_rate' };
		market = BigDecimal.divideUnsafe(statedBase, rate);
	} else if (sameCurrency && statedBase !== null) {
		market = statedBase;
	} else if (!creating && before.market_value != null) {
		market = heldMarket;
	} else {
		market = ZERO;
	}

	const marketChanged = creating || !BigDecimal.equals(market, heldMarket);

	let inBase: BigDecimal.BigDecimal | null = statedBase;
	if (inBase === null && (marketChanged || sent('fx_rate', 'currency'))) {
		if (sameCurrency) {
			inBase = market;
		} else if (BigDecimal.isZero(market)) {
			inBase = ZERO;
		} else if (rate === null) {
			return { ok: false, reason: 'missing_rate' };
		} else {
			inBase = BigDecimal.multiply(market, rate);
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
			patch.unrealised_pl = formatDecimal(BigDecimal.subtract(market, cost), 2);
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

export function* withTotals<S extends HoldingFigures>(
	changes: readonly HoldingChange<S>[],
	ctx: WriteCtx<'holding'>
) {
	if (changes.every(({ set }) => WATCHED_FIELDS.every((key) => set[key] === undefined))) {
		return changes.map(({ set }) => set);
	}
	const portfolio_settings = yield* ctx.query.portfolio_settings({ name: 'currency', limit: 1 });
	const base = portfolio_settings.rows[0]?.base_currency ?? 'USD';
	const results = changes.map((change) => normalizeHolding(change, base));
	for (const [row, result] of results.entries()) {
		if (!result.ok) {
			return result.reason === 'invalid_rate'
				? yield* ctx.refuse('errors.fx_rate_positive', { row, field: 'fx_rate' })
				: yield* ctx.refuse('errors.holding_rate', { row, field: 'fx_rate', values: { base } });
		}
	}
	return changes.map(({ set }, index) => {
		const result = results[index];
		return result && result.ok ? { ...set, ...result.patch } : set;
	});
}
