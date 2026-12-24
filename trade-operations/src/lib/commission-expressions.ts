import type { PlainDate, Row } from '@norbital-ai/fuselage';
import { BigDecimal, Predicate, Result } from 'effect';
import { compile, context, evaluate, formula } from '@norbital-ai/fuselage';
import { addDays } from './quantities.js';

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
export const commissionRuleFields = [
	'currency',
	'effective_on',
	'active',
	'eligibility_expression',
	'amount_expression',
	'parameters',
	'basis_unit',
	'fixed_rate',
	'spread_pct',
	'paid_by'
] as const;
export type CommissionRule = Pick<Row<'commission_rules'>, (typeof commissionRuleFields)[number]>;
/** The commission rule in force for an order's currency on its day: the latest one that is on. */
export const commissionRule = (
	rules: readonly CommissionRule[],
	{ currency, ordered_on }: Pick<Row<'orders'>, 'currency' | 'ordered_on'>
) =>
	rules
		.filter((r) => r.active && r.currency === currency && r.effective_on <= ordered_on)
		.toSorted((a, b) => b.effective_on.localeCompare(a.effective_on))[0];

/**
 * One currency's rules as the versions they are, newest first: each pays the orders dated from its day until the day
 * before the next one that is on. Changing one therefore reaches the orders of its own days and no others.
 */
export const commissionVersions = <R extends Pick<CommissionRule, 'effective_on' | 'active'>>(
	rules: readonly R[],
	today: PlainDate
) =>
	rules
		.toSorted((a, b) => b.effective_on.localeCompare(a.effective_on))
		.map((rule) => {
			const next = rules
				.flatMap(({ active, effective_on }) =>
					active && effective_on > rule.effective_on ? [effective_on] : []
				)
				.toSorted()[0];
			const until = next === undefined ? null : addDays(next, -1);
			return {
				rule,
				until,
				state: !rule.active
					? ('off' as const)
					: rule.effective_on > today
						? ('upcoming' as const)
						: until !== null && until < today
							? ('ended' as const)
							: ('in_force' as const)
			};
		});
