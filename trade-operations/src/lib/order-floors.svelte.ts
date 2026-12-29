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
	const priced = $derived(order());
	const regionRead = $derived(
		priced?.warehouse
			? ctx.query.warehouses({ name: 'row', where: { id: { eq: priced.warehouse } }, limit: 1 })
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
	const floorsRead = $derived(scope ? ctx.query.pricing_floors(orderFloorsRead(scope)) : null);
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
