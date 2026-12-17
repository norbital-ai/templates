import type { Id } from '@norbital-ai/fuselage';

/** The price-free fields (beside `id`) of each record logistics reads, wherever it appears (as a model or as another model's layer). */
export const logisticsOrder = [
	'number',
	'direction',
	'party',
	'owner',
	'warehouse',
	'linked',
	'archived',
	'active',
	'open_line_count',
	'unreported_line_count',
	'line_count',
	'ordered_on',
	'estimated_delivery_date',
	'party_name',
	'kingdee'
] as const;
export const logisticsOrderGroup = [
	'order',
	'sequence',
	'label',
	'estimated_delivery_date',
	'notes'
] as const;
export const logisticsLine = [
	'order',
	'group',
	'product',
	'product_code',
	'product_name',
	'unit',
	'packaging',
	'quantity',
	'shipped_quantity',
	'line_closed',
	'remaining_quantity',
	'open_qty',
	'reserved'
] as const;
export const logisticsDocument = [
	'order',
	'erp_id',
	'kind',
	'reference',
	'status',
	'credit_check',
	'source_updated_at'
] as const;
export const logisticsCreditRelease = [
	'delivery_fid',
	'bill_number',
	'bill_on',
	'party',
	'order',
	'delivery',
	'settlement_name',
	'source_status',
	'approval_status',
	'status',
	'block_reasons',
	'route',
	'released_by',
	'released_at',
	'observed_at'
] as const;
export const logisticsProduct = [
	'external_code',
	'source_number',
	'source',
	'name',
	'spec',
	'category',
	'producing_area',
	'brand',
	'brand_en',
	'logistics_handler',
	'unit',
	'active'
] as const;
export const logisticsParty = [
	'external_code',
	'source_number',
	'source',
	'name',
	'kind',
	'currency',
	'active',
	'region',
	'address',
	'phone',
	'source_updated_at'
] as const;

export function normalizeBrandKey(value: string | null | undefined): string | null {
	const trimmed = value?.trim();
	return trimmed ? trimmed.toLowerCase() : null;
}

export function buildBrandLogisticsMap(
	rows: readonly { readonly brand: string; readonly logistics_handler: Id<'sys_user'> }[]
): Map<string, Id<'sys_user'>> {
	const map = new Map<string, Id<'sys_user'>>();
	for (const row of rows) {
		const key = normalizeBrandKey(row.brand);
		if (key && !map.has(key)) map.set(key, row.logistics_handler);
	}
	return map;
}

export function matchProductLogistics(
	product: {
		readonly logistics_handler?: Id<'sys_user'> | null | undefined;
		readonly brand?: string | null | undefined;
		readonly brand_en?: string | null | undefined;
	},
	brandMap: ReadonlyMap<string, Id<'sys_user'>>
): Id<'sys_user'> | null {
	if (product.logistics_handler) return product.logistics_handler;
	const zh = normalizeBrandKey(product.brand);
	if (zh) {
		const hit = brandMap.get(zh);
		if (hit) return hit;
	}
	const en = normalizeBrandKey(product.brand_en);
	if (en) {
		const hit = brandMap.get(en);
		if (hit) return hit;
	}
	return null;
}

/** Distinct matched logistics handlers across ordered order products (first-seen order preserved). */
export function resolveOrderLogisticsHandlers(
	products: readonly {
		readonly logistics_handler?: Id<'sys_user'> | null | undefined;
		readonly brand?: string | null | undefined;
		readonly brand_en?: string | null | undefined;
	}[],
	brandMap: ReadonlyMap<string, Id<'sys_user'>>
): Id<'sys_user'>[] {
	const out: Id<'sys_user'>[] = [];
	const seen = new Set<Id<'sys_user'>>();
	for (const product of products) {
		const handler = matchProductLogistics(product, brandMap);
		if (handler && !seen.has(handler)) {
			seen.add(handler);
			out.push(handler);
		}
	}
	return out;
}
