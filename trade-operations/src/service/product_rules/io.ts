// Thin CEL compilation, evaluation, and `PageContext` query adapter for product catalogue mark rules.
import { compile, context, evaluate, type Id } from '@norbital-ai/fuselage';
import type { PageContext } from '@norbital-ai/fuselage/page';
import { Result } from 'effect';
import type { ListedProduct, ProductMark, ProductRules } from './+service.js';

type ProductListCtx = Pick<
	PageContext<
		| 'manager'
		| 'finance'
		| 'sales'
		| 'sales_all_orders'
		| 'procurement'
		| 'procurement_all_orders'
		| '$approval'
	>,
	'query'
>;

const months = { kind: 'int' } as const;
const facts = context({
	months_since_last_sale: months,
	months_since_last_purchase: months,
	months_since_last_order: months,
	months_since_added: months
});

export function productMarks(
	products: readonly ListedProduct[],
	rules: ProductRules
): Result.Result<ReadonlyMap<Id<'products'>, ProductMark>, string> {
	const hidden = compile(facts, rules.hidden_when, 'bool');
	if ('error' in hidden) return Result.fail(hidden.error);
	const fresh = compile(facts, rules.new_when, 'bool');
	if ('error' in fresh) return Result.fail(fresh.error);
	return Result.try({
		try: () =>
			new Map(
				products.map(({ id, facts: of }): readonly [Id<'products'>, ProductMark] => [
					id,
					evaluate(fresh, of) ? 'new' : evaluate(hidden, of) ? 'hidden' : 'plain'
				])
			),
		catch: (cause) => (cause instanceof Error ? cause.message : String(cause))
	});
}

export const productListReads = (ctx: ProductListCtx) => ({
	products: ctx.query.products({
		name: 'listed',
		where: { active: { eq: true } },
		limit: 10_000,
		omit: ['brand']
	}),
	order_lines: ctx.query.order_lines({
		name: 'default',
		as_of: 'approved',
		where: { order: { is: { voided: { eq: false } } } },
		aggregate: {
			by: ['product', 'order.direction'],
			min: ['order.ordered_on'],
			max: ['order.ordered_on']
		},
		limit: 10_000
	}),
	commercial_settings: ctx.query.commercial_settings({
		name: 'default',
		where: { code: { eq: 'default' } },
		limit: 1
	})
});

export const productList = (reads: ReturnType<typeof productListReads>) => {
	const products = reads.products.current;
	const order_lines = reads.order_lines.current;
	const commercial_settings = reads.commercial_settings.current;
	return products && order_lines && commercial_settings
		? { products, order_lines, commercial_settings }
		: undefined;
};
