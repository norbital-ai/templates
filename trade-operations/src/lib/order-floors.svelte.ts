// Client-only runes store for pricing floor reads on an order form.
import type { Id, PlainDate, Row } from '@norbital-ai/fuselage';
import type { PageContext } from '@norbital-ai/fuselage/page';
import type { FloorBook } from '../service/commercial/+service.js';

type PricedOrder = {
	readonly warehouse: Id<'warehouses'> | null;
	readonly currency: Row<'pricing_floors'>['currency'] | null;
	readonly on: PlainDate;
	readonly products: readonly Id<'products'>[] | null;
};

const orderFloorsRead = ({
	currency,
	group_code,
	on,
	products
}: {
	readonly currency: Row<'pricing_floors'>['currency'];
	readonly group_code: string;
	readonly on: Row<'pricing_floors'>['effective_on'];
	readonly products: readonly Id<'products'>[];
}) =>
	({
		name: 'book',
		where: {
			product: { in: products },
			currency: { eq: currency },
			group_code: { eq: group_code },
			effective_on: { lte: on }
		},
		order_by: { effective_on: 'desc' },
		limit: 10_000
	}) as const;

export function orderFloors(ctx: PageContext, order: () => PricedOrder | null) {
	const floorsCtx = $derived(ctx.with({ query: { warehouses: 'row', pricing_floors: 'book' } }));
	const priced = $derived(order());
	const regionRead = $derived(
		floorsCtx !== null && priced?.warehouse
			? floorsCtx.query.warehouses({
					name: 'row',
					where: { id: { eq: priced.warehouse } },
					limit: 1
				})
			: null
	);
	const groupCode = $derived(regionRead?.current?.rows[0]?.group_code || null);
	const scope = $derived(
		priced && groupCode !== null && priced.currency !== null && priced.products?.length
			? {
					currency: priced.currency,
					group_code: groupCode,
					on: priced.on,
					products: priced.products
				}
			: null
	);
	const floorsRead = $derived(
		floorsCtx !== null && scope ? floorsCtx.query.pricing_floors(orderFloorsRead(scope)) : null
	);
	const book = $derived.by((): FloorBook | null => {
		if (!priced?.products || (regionRead !== null && !regionRead.current)) return null;
		const answered = floorsRead?.current;
		return {
			groups: groupCode === null ? [] : [groupCode],
			products: answered && scope ? scope.products : [],
			floors: answered?.rows ?? []
		};
	});
	return {
		get group_code() {
			return groupCode;
		},
		get book() {
			return book;
		},
		get error() {
			return regionRead?.error ?? floorsRead?.error ?? null;
		}
	};
}

/**
 * Batched pricing floor read for an entire visible page of sales orders (1 query total instead of N per-row reads).
 */
export function batchOrderFloors(
	ctx: PageContext,
	params: () => {
		readonly enabled: boolean;
		readonly products: readonly Id<'products'>[];
		readonly warehouses: readonly Id<'warehouses'>[];
		readonly knownWarehouses?:
			readonly { readonly id: Id<'warehouses'>; readonly group_code?: string | null }[] | undefined;
		readonly readWarehouses: boolean;
	}
) {
	const floorsCtx = $derived(ctx.with({ query: { warehouses: 'row', pricing_floors: 'book' } }));
	const current = $derived(params());
	const warehousesRead = $derived(
		floorsCtx !== null && current.enabled && current.readWarehouses && current.warehouses.length > 0
			? floorsCtx.query.warehouses({
					name: 'row',
					where: { id: { in: current.warehouses } },
					limit: current.warehouses.length
				})
			: null
	);
	const warehouseGroupById = $derived.by(() => {
		const rows = current.knownWarehouses ?? warehousesRead?.current?.rows;
		if (!rows) return null;
		const map = new Map<Id<'warehouses'>, string>();
		for (const w of rows) {
			if (w.group_code) map.set(w.id, w.group_code);
		}
		return map;
	});
	const floorsRead = $derived(
		floorsCtx !== null && current.enabled && current.products.length > 0
			? floorsCtx.query.pricing_floors({
					name: 'book',
					where: { product: { in: current.products } },
					order_by: { effective_on: 'desc' },
					limit: 10_000
				})
			: null
	);
	const book = $derived.by((): FloorBook | null => {
		if (!floorsRead?.current || !warehouseGroupById) return null;
		return {
			groups: [...new Set(warehouseGroupById.values())],
			products: current.products,
			floors: floorsRead.current.rows
		};
	});
	return {
		get warehouseGroupById() {
			return warehouseGroupById;
		},
		get book() {
			return book;
		},
		get error() {
			return warehousesRead?.error ?? floorsRead?.error ?? null;
		}
	};
}
