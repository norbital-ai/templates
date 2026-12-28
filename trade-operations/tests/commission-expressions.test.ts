import { PlainDate } from '@norbital-ai/fuselage';
import { decimalText } from './test-runtime.js';
import { BigDecimal, Effect } from 'effect';
import { expect, it as test, layer } from '@effect/vitest';
import {
	commissionContext,
	commissionFault,
	evaluateCommission,
	DEFAULT_COMMISSION_EXPRESSION
} from '../src/lib/commission-expressions.js';
import { commissionRule, commissionSale } from './commission-kit.js';
import { Trade, confirm, draft, shared } from './kit.js';
import { commissionOf } from './reads.js';
import { committed } from '@norbital-ai/fuselage-cli/test';
const context = (over: Partial<Parameters<typeof commissionContext>[0]> = {}) =>
	commissionContext({
		quantity: '1000',
		net: '2000',
		floor_net: '1',
		factor: '0.001',
		product_code: 'SKU-1',
		product_name: 'Steel',
		unit: 'kg',
		currency: 'SGD',
		ordered_on: '2026-10-10',
		party_code: 'C1',
		fixed_rate: '10',
		spread_pct: '20',
		parameters: [],
		...over
	});
const cents = (amount: BigDecimal.BigDecimal) =>
	BigDecimal.format(BigDecimal.round(amount, { scale: 2, mode: 'half-from-zero' }));
const evalAmount = (
	eligibility: string,
	amount: string,
	values: ReturnType<typeof commissionContext>
) => {
	const result = evaluateCommission(eligibility, amount, values);
	if (!result.ok) throw new Error(`${result.phase}: ${result.error}`);
	return result.amount;
};
test('CEL decimals configure tiers, eligibility, caps and exact large monetary values', () => {
	expect(cents(evalAmount('true', DEFAULT_COMMISSION_EXPRESSION, context()))).toBe('210');
	expect(
		cents(
			evalAmount(
				'quantity >= 1000 && product.code == "SKU-1"',
				'min(net * params.rate, params.cap)',
				context({
					parameters: [
						{ name: 'rate', value: '0.15' },
						{ name: 'cap', value: '250' }
					]
				})
			)
		)
	).toBe('250');
	expect(evaluateCommission('quantity > 1000', 'net * decimal("0.05")', context())).toMatchObject({
		ok: true,
		eligible: false
	});
	expect(
		cents(
			evalAmount(
				'true',
				'net >= 2000 ? net * decimal("0.1") : net * decimal("0.05")',
				context({ floor_net: null, factor: null })
			)
		)
	).toBe('200');
	expect(
		cents(evalAmount('true', 'net + decimal("0.01")', context({ net: '9007199254740993.12' })))
	).toBe('9007199254740993.13');
	for (const source of ['net / 0', '"not money"', 'unknown_fact * 2'])
		expect(evaluateCommission('true', source, context())).toMatchObject({ ok: false });
	expect(evaluateCommission('net', 'net', context())).toMatchObject({
		ok: false,
		phase: 'eligibility_compile'
	});
});
layer(shared(), { excludeTestServices: true })('configured commission', (test) => {
	test.effect(
		'an SO is paid by the rule of its day as that rule stands: put right, it reaches every SO it dates',
		() =>
			Effect.gen(function* () {
				const t = yield* Trade;
				const as = yield* t.as(t.admin);
				const { rule } = yield* commissionRule(t);
				const { own } = yield* commissionSale(t, false);
				committed(
					yield* as.update.commission_rules([
						{
							target: yield* t.target('commission_rules', rule),
							set: {
								amount_expression: 'min(net * params.rate, params.cap)',
								eligibility_expression: 'product.unit == "kg"',
								parameters: [
									{ name: 'rate', value: '0.15' },
									{ name: 'cap', value: '250' }
								]
							}
						}
					])
				).of('commission_rules');
				yield* confirm(t, own.order);
				const f = yield* t.as(t.member(['finance']));
				expect(yield* commissionOf(f, {})).toMatchObject([
					{ order: own.order, amount: decimalText('250.00') }
				]);
				committed(
					yield* as.update.commission_rules([
						{
							target: yield* t.target('commission_rules', rule),
							set: { amount_expression: 'net * decimal("0.2")', parameters: [] }
						}
					])
				).of('commission_rules');
				expect(yield* commissionOf(f, {})).toMatchObject([
					{ order: own.order, amount: decimalText('400.00') }
				]);
				expect(
					yield* Effect.flip(
						as.update.commission_rules([
							{
								target: yield* t.target('commission_rules', rule),
								set: { amount_expression: 'net * (' }
							}
						])
					)
				).toMatchObject({ _tag: 'ActRefused' });
				expect(
					yield* Effect.flip(
						as.update.commission_rules([
							{
								target: yield* t.target('commission_rules', rule),
								set: {
									parameters: [
										{ name: 'rate', value: '0.1' },
										{ name: 'rate', value: '0.2' }
									]
								}
							}
						])
					)
				).toMatchObject({ _tag: 'ActRefused' });
			})
	);
	test.effect(
		'a net percentage rule works on a confirmed SO without optional floor or conversion facts',
		() =>
			Effect.gen(function* () {
				// runs after the configured rule: close the earlier rule on 2026-10-09 so chronological non-overlap holds
				const t = yield* Trade;
				const as = yield* t.as(t.admin);
				const existing = yield* as.query.commission_rules({
					name: 'default',
					where: { currency: { eq: 'SGD' }, active: { eq: true } },
					limit: 20
				});
				if (existing.rows.length > 0) {
					committed(
						yield* as.update.commission_rules(
							existing.rows.map(({ id, revision }) => ({
								target: { id, revision },
								set: { effective_until: PlainDate.make('2026-10-09') }
							}))
						)
					).of('commission_rules');
				}
				committed(
					yield* as.create.commission_rules([
						{
							currency: 'SGD',
							effective_on: PlainDate.make('2026-10-10'),
							eligibility_expression: 'true',
							amount_expression: 'net * decimal("0.05")',
							parameters: [],
							fixed_rate: '0',
							spread_pct: '0',
							active: true
						}
					])
				).of('commission_rules');
				const own = yield* draft(t);
				yield* confirm(t, own.order);
				expect(yield* commissionOf(as, { order: own.order })).toMatchObject([
					{ order: own.order, amount: decimalText('1.00') }
				]);
			})
	);
});

test('checks commission member paths against the declared formula roots', () => {
	expect(commissionFault('product.code == "SKU-1"', 'bool')).toBeUndefined();
	expect(commissionFault('product.cost > 0', 'bool')).toContain('product.cost');
	expect(commissionFault('rule.fixed_rate * basis_quantity', 'money')).toBeUndefined();
});
