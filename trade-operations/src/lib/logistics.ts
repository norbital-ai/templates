import { Effect } from 'effect';
import type { EffectCtx, Id, Row } from '@norbital-ai/fuselage';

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
	'product_spec',
	'unit',
	'packaging',
	'quantity',
	'shipped_quantity',
	'line_closed',
	'remaining_quantity',
	'open_qty'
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

/** The teams holding `logistics`: their active members are the only people an order's logistics handler may name. */
export const logisticsTeams = {
	where: { policies: { has: 'logistics' } },
	fields: ['id']
} as const;
export const logisticsStaff = (
	users: readonly Pick<Row<'sys_user'>, 'id' | 'team' | 'active'>[],
	teams: readonly Pick<Row<'sys_team'>, 'id'>[],
	id: Id<'sys_user'>
) => users.some((u) => u.id === id && u.active && teams.some((team) => team.id === u.team));

/** Resolve distinct active logistics handlers for a batch of orders from their line products and brand mappings. */
export const orderLogisticsTargets = Effect.fnUntraced(function* (
	ctx: Pick<EffectCtx<'orders'>, 'query'>,
	orders: readonly {
		readonly id: Id<'orders'>;
		readonly logistics_handler: Id<'sys_user'> | null;
	}[]
) {
	if (!orders.length) return new Map<Id<'orders'>, readonly Id<'sys_user'>[]>();
	const orderIds = orders.map((o) => o.id);
	const { order_lines, brand_logistics } = yield* ctx.query({
		order_lines: {
			where: { order: { in: orderIds } },
			fields: ['order', 'product'],
			limit: 10_000
		},
		brand_logistics: {
			fields: ['brand', 'logistics_handler'],
			limit: 1000
		}
	});
	const productIds = [...new Set(order_lines.rows.map((l) => l.product))];
	const { products } = productIds.length
		? yield* ctx.query({
				products: {
					where: { id: { in: productIds } },
					fields: ['brand', 'brand_en', 'logistics_handler'],
					limit: productIds.length
				}
			})
		: { products: { rows: [] } };
	const byProduct = new Map(products.rows.map((p) => [p.id, p]));
	const brandMap = buildBrandLogisticsMap(brand_logistics.rows);
	const linesByOrder = Map.groupBy(order_lines.rows, (l) => l.order);
	const rawByOrder = new Map<Id<'orders'>, Id<'sys_user'>[]>();
	const candidateIds = new Set<Id<'sys_user'>>();
	for (const order of orders) {
		const orderProducts = (linesByOrder.get(order.id) ?? []).flatMap((l) => {
			const p = byProduct.get(l.product);
			return p ? [p] : [];
		});
		const matched = resolveOrderLogisticsHandlers(orderProducts, brandMap);
		if (order.logistics_handler && !matched.includes(order.logistics_handler))
			matched.unshift(order.logistics_handler);
		rawByOrder.set(order.id, matched);
		for (const uid of matched) candidateIds.add(uid);
	}
	if (!candidateIds.size) return new Map<Id<'orders'>, readonly Id<'sys_user'>[]>();
	const { sys_user, sys_team } = yield* ctx.query({
		sys_user: {
			where: { id: { in: [...candidateIds] } },
			fields: ['team', 'active'],
			limit: candidateIds.size
		},
		sys_team: logisticsTeams
	});
	const activeHandlers = new Set(
		[...candidateIds].filter((uid) => logisticsStaff(sys_user.rows, sys_team.rows, uid))
	);
	return new Map<Id<'orders'>, readonly Id<'sys_user'>[]>(
		orders.map((order) => [
			order.id,
			(rawByOrder.get(order.id) ?? []).filter((uid) => activeHandlers.has(uid))
		])
	);
});
