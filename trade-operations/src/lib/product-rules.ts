// Which products the order form folds away, and which it marks as new. Both are yes-or-no rules an administrator
// writes over what is known of a product today; nothing is stored on a product and nothing runs on a timer.
import {
	compile,
	context,
	evaluate,
	formula,
	type Id,
	type PlainDate,
	type Row
} from '@norbital-ai/fuselage';
import { Result } from 'effect';
import type { Reader } from './reads.js';

/** Folded away: no order has named the product for a year, and it did not come within that year either. */
export const DEFAULT_HIDDEN_WHEN = 'months_since_last_order >= 12 && months_since_added >= 12';
/** Marked as new: the product came within the month. */
export const DEFAULT_NEW_WHEN = 'months_since_added < 1';
/** What a rule reads where something never happened: longer ago than any rule asks about. */
export const NEVER = 999;

/**
 * What a rule may read of a product: whole months back from today, `NEVER` where there was none. A product came on the
 * day of its first order, or on the day it first appeared here when nobody has ordered it.
 */
export type ProductFacts = {
	readonly months_since_last_sale: number;
	readonly months_since_last_purchase: number;
	/** The smaller of the two above. */
	readonly months_since_last_order: number;
	readonly months_since_added: number;
};
const months = { kind: 'int' } as const;
const facts = context({
	months_since_last_sale: months,
	months_since_last_purchase: months,
	months_since_last_order: months,
	months_since_added: months
});

/** Why a rule cannot be kept: it is empty or too long, names what a rule cannot read, or does not answer yes or no. */
export const productRuleFault = (rule: string): string | undefined =>
	rule.trim() === '' || rule.length > 2000
		? 'A product rule must have 1–2000 characters.'
		: formula(facts, 'bool')(rule);

/**
 * Whole months from `from` to `to`: a month counts once its day is reached, and a day still to come counts none.
 * `from` may be an instant: its day is its first ten characters.
 */
export const monthsBetween = (from: string, to: PlainDate) => {
	const count = (day: string) => Number(day.slice(0, 4)) * 12 + Number(day.slice(5, 7));
	return Math.max(0, count(to) - count(from) - (to.slice(8) < from.slice(8, 10) ? 1 : 0));
};

/**
 * Every product on offer, when each was first and last sold and bought, and the two rules: one trip. The orders are
 * the ones the reader may read, so the rules mean the same to everybody only where every team reads every order.
 */
export const productListReads = <E>({ query }: Reader<E>) => ({
	products: query.products({
		name: 'listed',
		where: { active: { eq: true } },
		limit: 10_000,
		omit: ['brand']
	}),
	order_lines: query.order_lines({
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
	commercial_settings: query.commercial_settings({
		name: 'default',
		where: { code: { eq: 'default' } },
		limit: 1
	})
});
/** That answer as a page has it, once all of it is read. */
export const productList = (reads: ReturnType<typeof productListReads>) => {
	const products = reads.products.current;
	const order_lines = reads.order_lines.current;
	const commercial_settings = reads.commercial_settings.current;
	return products && order_lines && commercial_settings
		? { products, order_lines, commercial_settings }
		: undefined;
};
/** What the rules need of that answer: the products, and when each was ordered in either direction. */
type Dated = { readonly 'order.ordered_on'?: PlainDate | null };
export type ProductActivity = {
	readonly products: {
		readonly rows: readonly (Pick<
			Row<'products'>,
			'id' | 'name' | 'source_number' | 'external_code' | 'spec'
		> & { readonly created_at: string })[];
	};
	readonly order_lines: {
		readonly rows: readonly {
			readonly key: {
				readonly product: Id<'products'>;
				readonly 'order.direction': Row<'orders'>['direction'] | null;
			};
			readonly min?: Dated;
			readonly max?: Dated;
		}[];
	};
};
type StoredRules = {
	readonly commercial_settings: {
		readonly rows: readonly Pick<
			Row<'commercial_settings'>,
			'product_hidden_when' | 'product_new_when'
		>[];
	};
};

export type ListedProduct = {
	readonly id: Id<'products'>;
	readonly name: string;
	/** What the company calls it by: Kingdee's item number, or its internal code where it has none. */
	readonly code: string;
	readonly spec: string | null;
	readonly facts: ProductFacts;
};
/**
 * The products by name, with what a rule reads of each. A product came on the day of its first order, or on the day it
 * first appeared here when that was earlier. So one nobody ever ordered counts as new for a month after a workspace is
 * first loaded: Kingdee keeps the day an item was added (`t_BaseProperty`), which the products feed does not read yet.
 */
export function listedProducts(
	answer: ProductActivity,
	today: PlainDate
): readonly ListedProduct[] {
	type Seen = { first: PlainDate | null; sold: PlainDate | null; purchased: PlainDate | null };
	const seen = new Map<string, Seen>();
	for (const { key, min, max } of answer.order_lines.rows) {
		const first = min?.['order.ordered_on'] ?? null;
		const last = max?.['order.ordered_on'] ?? null;
		const found = seen.get(key.product) ?? { first: null, sold: null, purchased: null };
		if (first !== null && (found.first === null || first < found.first)) found.first = first;
		if (key['order.direction'] === 'sales') found.sold = last;
		else found.purchased = last;
		seen.set(key.product, found);
	}
	const since = (day: PlainDate | null | undefined) => (day ? monthsBetween(day, today) : NEVER);
	return answer.products.rows
		.toSorted((a, b) => a.name.localeCompare(b.name))
		.map((product) => {
			const found = seen.get(product.id);
			const sale = since(found?.sold);
			const purchase = since(found?.purchased);
			const here = monthsBetween(product.created_at, today);
			return {
				id: product.id,
				name: product.name,
				code: product.source_number ?? product.external_code,
				spec: product.spec,
				facts: {
					months_since_last_sale: sale,
					months_since_last_purchase: purchase,
					months_since_last_order: Math.min(sale, purchase),
					months_since_added: found?.first
						? Math.max(monthsBetween(found.first, today), here)
						: here
				}
			};
		});
}

export type ProductRules = { readonly hidden_when: string; readonly new_when: string };
export const productRulesOf = (answer: StoredRules): ProductRules => {
	const row = answer.commercial_settings.rows[0];
	return {
		hidden_when: row?.product_hidden_when ?? DEFAULT_HIDDEN_WHEN,
		new_when: row?.product_new_when ?? DEFAULT_NEW_WHEN
	};
};

/** How the order form lists a product. One that both rules name is new: a new product is never folded away. */
export type ProductMark = 'hidden' | 'new' | 'plain';
/** Each product's mark under the rules, or why a rule cannot be read. */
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
