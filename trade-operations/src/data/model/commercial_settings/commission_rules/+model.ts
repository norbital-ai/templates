import { Effect } from 'effect';
import { model } from '@norbital-ai/fuselage';
import {
	commissionFault,
	DEFAULT_COMMISSION_EXPRESSION
} from '../../../../lib/commission-expressions.js';
import {
	CommissionRuleService,
	withCommissionRules
} from '../../../../lib/services/commission-rules.js';

type Expressions = {
	readonly eligibility: string;
	readonly amount: string;
	readonly parameters: readonly { readonly name: string; readonly value: string }[];
};
/** Returns a validation fault if either expression fails to compile or any parameter is invalid; otherwise `null`. */
const expressionFault = ({ eligibility, amount, parameters }: Expressions): string | null => {
	if (!amount) return 'Missing amount expression';
	const fault = commissionFault(eligibility, 'bool') ?? commissionFault(amount, 'money');
	if (fault !== undefined) return fault;
	const names = new Set<string>();
	for (const parameter of parameters) {
		if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(parameter.name) || names.has(parameter.name))
			return 'Duplicate or invalid parameter name';
		names.add(parameter.name);
		if (!/^[+-]?\d+(?:\.\d+)?$/.test(parameter.value.trim())) return 'Invalid parameter value';
	}
	return null;
};
export default model('commission_rules', {
	description: 'models.commission_rules.description',
	record_label:
		"string(record.currency) + ' · ' + string(record.effective_on) + (record.effective_until != null ? ' – ' + string(record.effective_until) : '')",
	fields: {
		eligibility_expression: { kind: 'text', format: 'cel', default: 'true' },
		amount_expression: { kind: 'text', format: 'cel', default: DEFAULT_COMMISSION_EXPRESSION },
		parameters: {
			kind: 'json',
			optional: true,
			shape: {
				kind: 'object',
				fields: { name: { kind: 'text' }, value: { kind: 'text' } },
				many: true
			}
		},
		code: {
			kind: 'enum',
			values: ['default'],
			default: 'default',
			hidden: true
		},
		currency: {
			kind: 'currency'
		},
		effective_on: {
			kind: 'date'
		},
		// Inclusive end date; `null` means ongoing. Active rules per currency cannot overlap chronologically, but may leave gaps.
		effective_until: {
			kind: 'date',
			optional: true
		},
		basis_unit: {
			optional: true,
			kind: 'text'
		},
		fixed_rate: {
			default: '0',
			kind: 'money',
			currency: 'currency',
			scale: 4
		},
		spread_pct: {
			default: '0',
			kind: 'decimal',
			scale: 2,
			min: 0,
			max: 100
		},
		// the day a receipt must arrive by to earn: the invoice's due date, or thirty days after it was issued
		paid_by: {
			kind: 'enum',
			values: ['payment_terms', 'thirty_days'],
			default: 'payment_terms'
		},
		active: {
			kind: 'bool',
			default: true
		}
	},
	queries: { default: { fields: 'all' } },
	constraints: {
		natural_key: { unique: ['code', 'currency', 'effective_on'], import_key: true },
		fixed_rate_nonnegative: {
			check: {
				fixed_rate: {
					gte: '0'
				}
			}
		}
	},
	indexes: { search: { text: ['basis_unit'] } },
	create: {
		fields: [
			'eligibility_expression',
			'amount_expression',
			'parameters',
			'code',
			'currency',
			'effective_on',
			'effective_until',
			'basis_unit',
			'fixed_rate',
			'spread_pct',
			'paid_by',
			'active'
		],
		transform: function* (changes, ctx) {
			const expressions = changes.map(({ after }) => ({
				eligibility: after.eligibility_expression ?? 'true',
				amount: after.amount_expression ?? DEFAULT_COMMISSION_EXPRESSION,
				parameters: after.parameters ?? []
			}));
			if (expressions.some((item) => expressionFault(item) !== null))
				return yield* ctx.refuse('errors.commission_expression_invalid');
			yield* withCommissionRules(
				ctx,
				Effect.gen(function* () {
					const rules = yield* CommissionRuleService;
					yield* rules.assertNonOverlapping(
						changes.map(({ after }, row) => ({
							row,
							rule: {
								id: after.id,
								currency: after.currency,
								effective_on: after.effective_on,
								effective_until: after.effective_until ?? null,
								active: after.active ?? true
							}
						}))
					);
				})
			);
			return changes.map(({ set }) => set);
		}
	},
	update: {
		fields: [
			'eligibility_expression',
			'amount_expression',
			'parameters',
			'effective_on',
			'effective_until',
			'fixed_rate',
			'spread_pct',
			'paid_by',
			'active'
		],
		transform: function* (changes, ctx) {
			const expressions = changes.map(({ after }) => ({
				eligibility: after.eligibility_expression,
				amount: after.amount_expression,
				parameters: after.parameters ?? []
			}));
			if (expressions.some((item) => expressionFault(item) !== null))
				return yield* ctx.refuse('errors.commission_expression_invalid');
			yield* withCommissionRules(
				ctx,
				Effect.gen(function* () {
					const rules = yield* CommissionRuleService;
					yield* rules.assertNonOverlapping(
						changes.map(({ after }, row) => ({
							row,
							rule: {
								id: after.id,
								currency: after.currency,
								effective_on: after.effective_on,
								effective_until: after.effective_until ?? null,
								active: after.active
							}
						}))
					);
				})
			);
			return changes.map((c) => c.set);
		}
	}
});
