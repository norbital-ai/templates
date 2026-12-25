// Which products the order form folds away and which it marks as new: the months a rule reads, the rules themselves,
// and that a rule nobody can read is never kept.
import { PlainDate } from '@norbital-ai/fuselage';
import { expect, it } from '@effect/vitest';
import { Effect, Result } from 'effect';
import type { Caller } from '@norbital-ai/fuselage-cli/test';
import {
	DEFAULT_HIDDEN_WHEN,
	DEFAULT_NEW_WHEN,
	listedProducts,
	monthsBetween,
	NEVER,
	productListReads,
	productMarks,
	productRuleFault,
	productRulesOf
} from '../src/lib/product-rules.js';
import { draft, PRODUCT, SETTINGS, workspace } from './kit.js';
import { fixtureId } from './test-runtime.js';

/** The products as whoever writes orders reads them. */
const productsOf = (as: Pick<Caller, 'query'>) =>
	Effect.all(productListReads(as), { concurrency: 'unbounded' });
const day = PlainDate.make;
const TODAY = day('2026-12-24');
const defaults = { hidden_when: DEFAULT_HIDDEN_WHEN, new_when: DEFAULT_NEW_WHEN };

it('a month counts once its day is reached, and a day still to come counts none', () => {
	expect(monthsBetween(day('2026-11-24'), TODAY)).toBe(1);
	expect(monthsBetween(day('2026-11-25'), TODAY)).toBe(0);
	expect(monthsBetween(day('2025-12-24'), TODAY)).toBe(12);
	expect(monthsBetween(day('2025-12-25'), TODAY)).toBe(11);
	expect(monthsBetween(day('2026-01-31'), day('2026-02-28'))).toBe(0);
	expect(monthsBetween(day('2027-01-01'), TODAY)).toBe(0);
	// an instant counts from its day
	expect(monthsBetween('2026-10-24T23:59:59.000Z', TODAY)).toBe(2);
});

const product = (id: string, created_at: string) => ({
	id: fixtureId('products', id),
	name: id,
	source_number: null,
	external_code: id,
	spec: null,
	created_at
});
type Day = Parameters<typeof PlainDate.make>[0];
const ordered = (id: string, direction: 'sales' | 'purchasing', first: Day, last: Day) => ({
	key: { product: fixtureId('products', id), 'order.direction': direction },
	min: { 'order.ordered_on': day(first) },
	max: { 'order.ordered_on': day(last) }
});
const A = '019b76dc-5d80-7000-b01f-000000000001';
const B = '019b76dc-5d80-7000-b01f-000000000002';
const C = '019b76dc-5d80-7000-b01f-000000000003';
const D = '019b76dc-5d80-7000-b01f-000000000004';
const listed = listedProducts(
	{
		products: {
			rows: [
				// sold last month and bought long ago; here since this month only
				product(A, '2026-12-10T00:00:00.000Z'),
				// not ordered for two years
				product(B, '2026-12-10T00:00:00.000Z'),
				// never ordered, and it came this month
				product(C, '2026-12-10T00:00:00.000Z'),
				// never ordered, and it came long ago
				product(D, '2024-01-01T00:00:00.000Z')
			]
		},
		order_lines: {
			rows: [
				ordered(A, 'purchasing', '2020-03-01', '2023-06-01'),
				ordered(A, 'sales', '2021-01-15', '2026-11-20'),
				ordered(B, 'sales', '2019-05-05', '2024-12-01')
			]
		}
	},
	TODAY
);
const facts = Object.fromEntries(listed.map(({ name, facts: of }) => [name, of]));

it('a rule reads whole months since the last sale, purchase and order, and since the product came', () => {
	expect(facts[A]).toEqual({
		months_since_last_sale: 1,
		months_since_last_purchase: 42,
		months_since_last_order: 1,
		// its first order, far earlier than the day it appeared here
		months_since_added: 81
	});
	expect(facts[B]).toMatchObject({
		months_since_last_sale: 24,
		months_since_last_purchase: NEVER,
		months_since_last_order: 24
	});
	// never ordered: it came the day it first appeared here
	expect(facts[C]).toMatchObject({ months_since_last_order: NEVER, months_since_added: 0 });
	expect(facts[D]).toMatchObject({ months_since_last_order: NEVER, months_since_added: 35 });
});

const marksOf = (rules: { hidden_when: string; new_when: string }) => {
	const marks = productMarks(listed, rules);
	return Result.isSuccess(marks)
		? Object.fromEntries(listed.map(({ id, name }) => [name, marks.success.get(id)]))
		: marks.failure;
};
it('the default rules fold away what nobody ordered for a year and mark what came this month', () => {
	expect(marksOf(defaults)).toEqual({ [A]: 'plain', [B]: 'hidden', [C]: 'new', [D]: 'hidden' });
});
it('a product both rules name is new: a new product is never folded away', () => {
	expect(marksOf({ hidden_when: 'true', new_when: DEFAULT_NEW_WHEN })).toEqual({
		[A]: 'hidden',
		[B]: 'hidden',
		[C]: 'new',
		[D]: 'hidden'
	});
	expect(marksOf({ hidden_when: 'false', new_when: 'false' })).toEqual({
		[A]: 'plain',
		[B]: 'plain',
		[C]: 'plain',
		[D]: 'plain'
	});
});
it('a rule that misspells a name, or does not answer yes or no, is told why and marks nothing', () => {
	expect(productRuleFault(DEFAULT_HIDDEN_WHEN)).toBeUndefined();
	expect(
		productRuleFault('months_since_last_sale > 6 || months_since_last_purchase > 6')
	).toBeUndefined();
	expect(productRuleFault('')).toBeDefined();
	expect(productRuleFault('months_since_last_sael > 6')).toContain('months_since_last_sael');
	expect(productRuleFault('months_since_last_sale + 1')).toBeDefined();
	expect(marksOf({ hidden_when: 'months_since_last_sael > 6', new_when: 'false' })).toContain(
		'months_since_last_sael'
	);
});

it.live(
	'whoever writes orders reads the products with their months, and a broken rule is never kept',
	() =>
		Effect.gen(function* () {
			const t = yield* workspace();
			yield* draft(t, 'sales', undefined, '2026-12-01');
			// the months come from the orders the reader may read: here everybody reads every order, as the teams do
			for (const policy of ['sales', 'procurement', 'manager'] as const) {
				const answer = yield* productsOf(yield* t.as(t.member([policy, 'all_orders'])));
				expect(productRulesOf(answer)).toEqual(defaults);
				const mine = listedProducts(answer, TODAY).find(({ id }) => id === PRODUCT);
				// the order just drafted is a sale of this month
				expect(mine?.facts).toMatchObject({
					months_since_last_sale: 0,
					months_since_last_purchase: NEVER
				});
			}
			const configurator = yield* t.as(t.member(['configuration']));
			const set = (product_hidden_when: string) =>
				Effect.gen(function* () {
					return yield* configurator.update.commercial_settings([
						{
							target: yield* t.target('commercial_settings', SETTINGS),
							set: { product_hidden_when }
						}
					]);
				});
			expect(yield* Effect.flip(set('months_since_last_sael > 6'))).toMatchObject({
				_tag: 'ActRefused'
			});
			yield* set('months_since_last_order >= 6');
			expect(productRulesOf(yield* productsOf(yield* t.as(t.member(['sales']))))).toEqual({
				...defaults,
				hidden_when: 'months_since_last_order >= 6'
			});
		})
);
