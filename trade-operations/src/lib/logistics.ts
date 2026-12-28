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
	'voided',
	'active',
	'open_line_count',
	'unreported_line_count',
	'line_count',
	'ordered_on',
	'estimated_delivery_date',
	'party_name',
	'kingdee'
] as const;
export const logisticsOrderGroup = ['order', 'sequence', 'estimated_delivery_date'] as const;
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
	'open_qty',
	'reserved'
] as const;
export const logisticsDocument = [
	'order',
	'erp_id',
	'kind',
	'reference',
	'status',
	'issued_on'
] as const;
export const logisticsCreditRelease = [
	'party',
	'source_status',
	'approval_status',
	'status',
	'deliveries',
	'delivery_count',
	'bill_numbers',
	'block_reasons',
	'route',
	'approved_fids',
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
	'address',
	'phone',
	'source_updated_at'
] as const;

/** The brands each active member of logistics handles, by their profile. */
export const logisticsAssignments = {
	name: 'default',
	where: {
		profile: {
			is: {
				user_id: {
					is: { active: { eq: true }, team: { is: { policies: { has: 'logistics' } } } }
				}
			}
		}
	},
	limit: 1000
} as const;

/** Who handles the brands given, whoever handles most of them first; `lead` is that person when no one else handles as many. */
export function brandHandlers(
	brands: readonly (Id<'brands'> | null)[],
	assignments: readonly {
		readonly brand: { readonly id: Id<'brands'> } | null;
		readonly profile: { readonly user_id: { readonly id: Id<'sys_user'> } | null } | null;
	}[]
): { readonly all: readonly Id<'sys_user'>[]; readonly lead: Id<'sys_user'> | null } {
	const handled = new Map<Id<'sys_user'>, number>();
	for (const brand of new Set(brands))
		for (const { brand: own, profile } of assignments)
			if (own && own.id === brand && profile?.user_id)
				handled.set(profile.user_id.id, (handled.get(profile.user_id.id) ?? 0) + 1);
	const [first, second, ...rest] = [...handled].sort(([, a], [, b]) => b - a);
	return {
		all: [first, second, ...rest].flatMap((entry) => (entry ? [entry[0]] : [])),
		lead: first && first[1] > (second?.[1] ?? 0) ? first[0] : null
	};
}

/** The teams holding `logistics`: their active members are the only people an order's logistics handler may name. */
export const logisticsTeams = {
	name: 'default',
	where: { policies: { has: 'logistics' } }
} as const;
export const logisticsStaff = (
	users: readonly Pick<Row<'sys_user'>, 'id' | 'team' | 'active'>[],
	teams: readonly Pick<Row<'sys_team'>, 'id'>[],
	id: Id<'sys_user'>
) => users.some((u) => u.id === id && u.active && teams.some((team) => team.id === u.team));

/** Who handles each order's logistics: the person it names, else those its lines' brands have. */
export const orderLogisticsTargets = Effect.fnUntraced(function* (
	ctx: Pick<EffectCtx<'orders'>, 'query'>,
	orders: readonly {
		readonly id: Id<'orders'>;
		readonly logistics_handler: Id<'sys_user'> | null;
	}[]
) {
	const unnamed = orders.flatMap((order) => (order.logistics_handler ? [] : [order.id]));
	const { order_lines, brand_assignments } = unnamed.length
		? yield* Effect.all(
				{
					order_lines: ctx.query.order_lines({
						name: 'brands',
						where: { order: { in: unnamed } },
						limit: 10_000
					}),
					brand_assignments: ctx.query.brand_assignments(logisticsAssignments)
				},
				{ concurrency: 'unbounded' }
			)
		: { order_lines: { rows: [] }, brand_assignments: { rows: [] } };
	const linesOf = Map.groupBy(order_lines.rows, (line) => line.order);
	return new Map<Id<'orders'>, readonly Id<'sys_user'>[]>(
		orders.map(({ id, logistics_handler }) => [
			id,
			logistics_handler
				? [logistics_handler]
				: brandHandlers(
						(linesOf.get(id) ?? []).map(({ product }) => product?.brand ?? null),
						brand_assignments.rows
					).all
		])
	);
});
