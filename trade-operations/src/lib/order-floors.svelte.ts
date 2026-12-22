// The floors an order's lines are priced against, as a page holds them: the newest of each product in its warehouse's
// region and its currency, on or before its date.
import type { Id, PlainDate } from '@norbital-ai/fuselage';
import type { PageContext } from '@norbital-ai/fuselage/page';
import { orderFloorsRead, type FloorBook, type FloorScope } from './commercial.js';

type PricedOrder = {
	readonly warehouse: Id<'warehouses'> | null;
	readonly currency: FloorScope['currency'] | null;
	readonly on: PlainDate;
	/** The products its lines name; `null` until they are known. */
	readonly products: readonly Id<'products'>[] | null;
};

/** `order` is `null` where no floor applies (a purchase, or a reader of no prices): then nothing is read. */
export function orderFloors(ctx: PageContext, order: () => PricedOrder | null) {
	const priced = $derived(order());
	const regionRead = $derived(
		priced
			? ctx.query({
					warehouses: {
						where: { id: { in: priced.warehouse ? [priced.warehouse] : [] } },
						fields: ['group_code'],
						limit: 1
					}
				})
			: null
	);
	const groupCode = $derived(regionRead?.current?.warehouses.rows[0]?.group_code || null);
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
	// fuselage-check:allow page-read-waterfall -- the floors are of the warehouse's region, which only its own read names
	const floorsRead = $derived(scope ? ctx.query(orderFloorsRead(scope)) : null);
	const book = $derived.by((): FloorBook | null => {
		if (!priced?.products || !regionRead?.current) return null;
		const answered = floorsRead?.current?.products.rows ?? [];
		return {
			groups: groupCode === null ? [] : [groupCode],
			products: answered.map((product) => product.id),
			floors: answered.flatMap((product) => product.pricing_floors)
		};
	});
	return {
		/** The warehouse's region; no floor applies without one. */
		get group_code() {
			return groupCode;
		},
		/** `null` until the warehouse is read. */
		get book() {
			return book;
		},
		get error() {
			return regionRead?.error ?? floorsRead?.error ?? null;
		}
	};
}
