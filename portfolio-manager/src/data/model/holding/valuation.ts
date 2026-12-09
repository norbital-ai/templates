import { BigDecimal } from 'effect';
import type { WriteCtx } from '@norbital-ai/fuselage';
import { isPosition } from '../../../lib/portfolio/book.ts';

type D = BigDecimal.BigDecimal;
// a declared default reaches a transform as the number it is written as
const dec = (value: string): D => BigDecimal.fromStringUnsafe(String(value));
const two = (value: D): string =>
	BigDecimal.format(
		BigDecimal.scale(BigDecimal.round(value, { scale: 2, mode: 'half-from-zero' }), 2)
	);

const FIGURES = [
	'asset_class',
	'currency',
	'quantity',
	'avg_cost',
	'unit_price',
	'fx_rate',
	'cost_value',
	'market_value',
	'value_base',
	'unrealised_pl'
] as const;
/** The figures of a line a write may send or leave. */
type Figures = { readonly [K in (typeof FIGURES)[number]]?: string | null | undefined };
type Change<S> = { readonly before: Figures | null; readonly set: S; readonly after: Figures };

/**
 * A line's cost, market value, base value and unrealised P&L, worked out from its quantity, average cost, unit price
 * and FX rate so nobody does the arithmetic; a total the write sends stands. Market and base value are one amount at
 * the line's rate (its own, 1 in the base currency, else the rate its stored totals imply), so either gives the other.
 * Null when the write needs that rate and none is known.
 */
const totals = ({ before, set, after }: Change<Figures>, base: string) => {
	const creating = before === null;
	const sent = (...keys: (keyof Figures)[]) => creating || keys.some((key) => set[key] != null);
	// a new line's form sends 0 for a total left empty
	const given = (key: 'market_value' | 'value_base') => {
		const value = set[key];
		return value != null && !(creating && BigDecimal.isZero(dec(value))) ? dec(value) : null;
	};
	const quantity = dec(after.quantity ?? '1');
	const product = (unit: string) => dec(two(BigDecimal.multiply(quantity, dec(unit))));

	const costed =
		after.avg_cost != null && set.cost_value == null && sent('quantity', 'avg_cost')
			? product(after.avg_cost)
			: null;
	const cost = costed ?? (after.cost_value == null ? null : dec(after.cost_value));
	const held = dec(before?.market_value ?? '0');
	const rate =
		after.fx_rate != null && !BigDecimal.isZero(dec(after.fx_rate))
			? dec(after.fx_rate)
			: after.currency === base
				? BigDecimal.fromBigInt(1n)
				: before?.value_base != null &&
					  before.currency === after.currency &&
					  !BigDecimal.isZero(held)
					? BigDecimal.divideUnsafe(dec(before.value_base), held)
					: null;

	const stated = given('value_base');
	let market = given('market_value');
	if (market === null && after.unit_price != null && sent('quantity', 'unit_price'))
		market = product(after.unit_price);
	if (market === null && creating && stated !== null) {
		if (rate === null) return null;
		market = BigDecimal.divideUnsafe(stated, rate);
	}
	market ??= dec(after.market_value ?? '0');
	const moved = creating || !BigDecimal.equals(market, held);

	let inBase = stated;
	if (inBase === null && (moved || sent('fx_rate', 'currency'))) {
		if (rate === null && !BigDecimal.isZero(market)) return null;
		inBase = rate === null ? market : BigDecimal.multiply(market, rate);
	}
	const gains =
		set.unrealised_pl == null &&
		cost !== null &&
		isPosition({ asset_class: after.asset_class ?? 'equity' }) &&
		(moved || costed !== null || set.cost_value != null);
	return {
		...(costed === null ? {} : { cost_value: two(costed) }),
		...(moved ? { market_value: two(market) } : {}),
		...(inBase === null ? {} : { value_base: two(inBase) }),
		...(gains ? { unrealised_pl: two(BigDecimal.subtract(market, cost)) } : {})
	};
};

/** Every change with its totals worked out; a write that touches no figure (the daily agent's) reads nothing. */
export function* withTotals<S extends Figures>(
	changes: readonly Change<S>[],
	ctx: WriteCtx<'holding'>
) {
	if (changes.every(({ set }) => FIGURES.every((key) => set[key] === undefined)))
		return changes.map(({ set }) => set);
	const { portfolio_settings } = yield* ctx.query({
		portfolio_settings: { fields: ['base_currency'], limit: 1 }
	});
	const base = portfolio_settings.rows[0]?.base_currency ?? 'USD';
	const worked = changes.map((change) => totals(change, base));
	const row = worked.indexOf(null);
	if (row >= 0)
		return yield* ctx.refuse('errors.holding_rate', { row, field: 'fx_rate', values: { base } });
	return changes.map(({ set }, index) => ({ ...set, ...worked[index] }));
}
