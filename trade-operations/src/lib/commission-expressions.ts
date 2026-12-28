import { BigDecimal, Predicate, Result } from 'effect';
import { compile, context, evaluate, formula, PlainDate, type Row } from '@norbital-ai/fuselage';

export const DEFAULT_COMMISSION_EXPRESSION =
	'basis_quantity * (rule.fixed_rate + max(spread, 0) * rule.spread_pct / 100)';
/** A CEL argument as a figure: a boxed decimal carries its `BigDecimal` as `value`. */
const decimal = (value: unknown): BigDecimal.BigDecimal =>
	Predicate.hasProperty(value, 'value') && BigDecimal.isBigDecimal(value.value)
		? value.value
		: typeof value === 'bigint'
			? BigDecimal.fromBigInt(value)
			: typeof value === 'number'
				? BigDecimal.fromNumberUnsafe(value)
				: BigDecimal.fromStringUnsafe(String(value));
const numeric = { kind: 'decimal' } as const;
const optionalNumeric = { kind: 'decimal', optional: true } as const;
const textKind = { kind: 'text' } as const;
const commission = context(
	{
		quantity: numeric,
		net: numeric,
		floor_net: optionalNumeric,
		basis_quantity: optionalNumeric,
		spread: optionalNumeric,
		product: { kind: 'object', fields: { code: textKind, name: textKind, unit: textKind } },
		order: {
			kind: 'object',
			fields: { currency: textKind, ordered_on: textKind, party_code: textKind }
		},
		rule: { kind: 'object', fields: { fixed_rate: numeric, spread_pct: numeric } },
		params: { kind: 'record', of: numeric }
	},
	{
		functions: {
			min: {
				signature: 'min(dyn, dyn): Decimal',
				// Returns the argument itself, so CEL keeps its own decimal box.
				fn: (a: unknown, b: unknown) =>
					BigDecimal.isLessThanOrEqualTo(decimal(a), decimal(b)) ? a : b
			},
			max: {
				signature: 'max(dyn, dyn): Decimal',
				fn: (a: unknown, b: unknown) =>
					BigDecimal.isGreaterThanOrEqualTo(decimal(a), decimal(b)) ? a : b
			}
		}
	}
);
type CommissionFacts = {
	quantity: string;
	net: string;
	floor_net: string | null;
	factor: string | null;
	product_code: string;
	product_name: string;
	unit: string;
	currency: string;
	ordered_on: string;
	party_code: string;
	fixed_rate: string;
	spread_pct: string;
	parameters: readonly {
		name: string;
		value: string;
	}[];
};
export function commissionContext(values: CommissionFacts) {
	const quantity = BigDecimal.fromStringUnsafe(values.quantity),
		factor = values.factor ? BigDecimal.fromStringUnsafe(values.factor) : null;
	const floor = values.floor_net === null ? null : BigDecimal.fromStringUnsafe(values.floor_net);
	return {
		quantity,
		net: BigDecimal.fromStringUnsafe(values.net),
		floor_net: floor,
		basis_quantity:
			factor && BigDecimal.isPositive(factor) ? BigDecimal.multiply(quantity, factor) : null,
		spread:
			floor && factor && BigDecimal.isPositive(factor) && BigDecimal.isPositive(quantity)
				? BigDecimal.scale(
						BigDecimal.round(
							BigDecimal.divideUnsafe(
								BigDecimal.subtract(
									BigDecimal.scale(
										BigDecimal.round(
											BigDecimal.divideUnsafe(BigDecimal.fromStringUnsafe(values.net), quantity),
											{ scale: 18 }
										),
										18
									),
									floor
								),
								factor
							),
							{ scale: 18 }
						),
						18
					)
				: null,
		product: { code: values.product_code, name: values.product_name, unit: values.unit },
		order: {
			currency: values.currency,
			ordered_on: values.ordered_on,
			party_code: values.party_code
		},
		rule: {
			fixed_rate: BigDecimal.fromStringUnsafe(values.fixed_rate),
			spread_pct: BigDecimal.fromStringUnsafe(values.spread_pct)
		},
		params: Object.fromEntries(
			values.parameters.map((p): [string, BigDecimal.BigDecimal] => [
				p.name,
				BigDecimal.fromStringUnsafe(p.value)
			])
		)
	};
}
type CommissionValues = ReturnType<typeof commissionContext>;
export const commissionFault = (source: string, result: 'bool' | 'money') =>
	source.trim() === '' || source.length > 8000
		? 'A commission expression must have 1–8000 characters.'
		: formula(commission, result)(source);
export type CommissionEvaluation =
	| { readonly ok: true; readonly eligible: boolean; readonly amount: BigDecimal.BigDecimal }
	| {
			readonly ok: false;
			readonly phase: 'eligibility_compile' | 'eligibility_eval' | 'amount_compile' | 'amount_eval';
			readonly error: string;
	  };

export function evaluateCommission(
	eligibility: string,
	amount: string,
	values: CommissionValues
): CommissionEvaluation {
	const eligible = compile(commission, eligibility, 'bool');
	if ('error' in eligible)
		return { ok: false, phase: 'eligibility_compile', error: eligible.error };
	const isEligible = Result.try({
		try: () => evaluate(eligible, values),
		catch: (cause) => (cause instanceof Error ? cause.message : String(cause))
	});
	if (Result.isFailure(isEligible))
		return { ok: false, phase: 'eligibility_eval', error: isEligible.failure };
	if (!isEligible.success) return { ok: true, eligible: false, amount: BigDecimal.fromBigInt(0n) };
	const result = compile(commission, amount, 'money');
	if ('error' in result) return { ok: false, phase: 'amount_compile', error: result.error };
	const computed = Result.try({
		try: () => evaluate(result, values),
		catch: (cause) => (cause instanceof Error ? cause.message : String(cause))
	});
	if (Result.isFailure(computed))
		return { ok: false, phase: 'amount_eval', error: computed.failure };
	return { ok: true, eligible: true, amount: computed.success };
}

/** What tells which commission rule an order falls under, and what that rule pays. */
export type CommissionRule = Pick<
	Row<'commission_rules'>,
	| 'currency'
	| 'effective_on'
	| 'active'
	| 'eligibility_expression'
	| 'amount_expression'
	| 'parameters'
	| 'basis_unit'
	| 'fixed_rate'
	| 'spread_pct'
	| 'paid_by'
> & { readonly effective_until?: PlainDate | null };
/**
 * The commission rule in force for an order's currency on its day: active, with `effective_on <= ordered_on`
 * and (`effective_until` unset or `ordered_on <= effective_until`). Orders in an intentional gap return `undefined`.
 */
export const commissionRule = (
	rules: readonly CommissionRule[],
	{ currency, ordered_on }: Pick<Row<'orders'>, 'currency' | 'ordered_on'>
) =>
	rules
		.filter((r) => {
			const until = r.effective_until ?? null;
			return (
				r.active &&
				r.currency === currency &&
				r.effective_on <= ordered_on &&
				(until === null || ordered_on <= until)
			);
		})
		.toSorted((a, b) => b.effective_on.localeCompare(a.effective_on))[0];

/** True when the order's currency has active commission rules but `ordered_on` falls in a chronological gap after the earliest rule. */
export const inCommissionGap = (
	rules: readonly Pick<
		CommissionRule,
		'currency' | 'effective_on' | 'effective_until' | 'active'
	>[],
	{ currency, ordered_on }: Pick<Row<'orders'>, 'currency' | 'ordered_on'>
) => {
	const active = rules.filter((r) => r.active && r.currency === currency);
	if (active.length === 0) return false;
	const earliest = active.map((r) => r.effective_on).toSorted()[0];
	if (!earliest || ordered_on < earliest) return false;
	return !active.some((r) => {
		const until = r.effective_until ?? null;
		return r.effective_on <= ordered_on && (until === null || ordered_on <= until);
	});
};

/**
 * One currency's rules as the versions they are, newest first: each pays the orders dated in `[effective_on, effective_until]`
 * (or up to the day before the next active version when `effective_until` is unset on legacy snapshots).
 */
export const commissionVersions = <
	R extends Pick<CommissionRule, 'effective_on' | 'effective_until' | 'active'>
>(
	rules: readonly R[],
	today: PlainDate
) => {
	const ordered = rules.toSorted((a, b) => b.effective_on.localeCompare(a.effective_on));
	let nextActiveStart: PlainDate | null = null;
	return ordered.map((rule) => {
		const explicitUntil = rule.effective_until ?? null;
		const implicitUntil =
			explicitUntil === null && nextActiveStart !== null
				? PlainDate.addDays(nextActiveStart, -1)
				: explicitUntil;
		if (rule.active) nextActiveStart = rule.effective_on;
		return {
			rule,
			until: implicitUntil,
			state: !rule.active
				? ('off' as const)
				: rule.effective_on > today
					? ('upcoming' as const)
					: implicitUntil !== null && implicitUntil < today
						? ('ended' as const)
						: ('in_force' as const)
		};
	});
};
