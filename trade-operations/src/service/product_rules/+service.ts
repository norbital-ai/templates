// Pure zero-runtime-dep product catalogue activity, recency months, read specs, and rule default selection service.
import type { Id, PlainDate } from '@norbital-ai/fuselage/pure';
import type { Row } from '@norbital-ai/fuselage';

/** Folded away: no order has named the product for a year, and it did not come within that year either. */
export const DEFAULT_HIDDEN_WHEN = 'months_since_last_order >= 12 && months_since_added >= 12';
/** Marked as new: the product came within the month. */
export const DEFAULT_NEW_WHEN = 'months_since_added < 1';
/** What a rule reads where something never happened: longer ago than any rule asks about. */
export const NEVER = 999;

const compareAscii = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

export type ProductFacts = {
	readonly months_since_last_sale: number;
	readonly months_since_last_purchase: number;
	readonly months_since_last_order: number;
	readonly months_since_added: number;
};

/**
 * Whole months from `from` to `to`: a month counts once its day is reached, and a day still to come counts none.
 * `from` may be an instant: its day is its first ten characters.
 */
export const monthsBetween = (from: string, to: PlainDate) => {
	const count = (day: string) => Number(day.slice(0, 4)) * 12 + Number(day.slice(5, 7));
	return Math.max(0, count(to) - count(from) - (to.slice(8) < from.slice(8, 10) ? 1 : 0));
};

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
	readonly code: string;
	readonly spec: string | null;
	readonly facts: ProductFacts;
};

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
		.toSorted((a, b) => compareAscii(a.name, b.name))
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

export type ProductMark = 'hidden' | 'new' | 'plain';
