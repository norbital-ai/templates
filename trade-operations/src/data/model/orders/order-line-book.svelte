<script lang="ts" module>
	import type { CurrencyCode, Id } from '@norbital-ai/fuselage';
	import type { FloorBook } from '../../../lib/commercial.js';
	/** What an order's line grid prices against, as its form stands. */
	export type LineBook = {
		/** The warehouse's region: no floor applies without one. */
		readonly group_code: string | null;
		/** The newest floor on or before the order date of each product read so far; `null` until the warehouse is read. */
		readonly floors: FloorBook | null;
		/** The unit of a product an unsaved line names (a stored line keeps its own). */
		readonly units: ReadonlyMap<string, string | null>;
		readonly error: { readonly message: string } | null;
	};
	export const isCurrency = (value: unknown): value is CurrencyCode =>
		typeof value === 'string' && value !== '' && value === value.toUpperCase();
</script>

<script lang="ts">
	// Reads only what the form's lines name: their products' units and floors, in its currency and warehouse region.
	import type { Snippet } from 'svelte';
	import { Option, Schema } from 'effect';
	import { id_of, PlainDate } from '@norbital-ai/fuselage';
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import type { FormState } from '@norbital-ai/ui';
	import { watch } from '@norbital-ai/ui/behaviors';
	import { orderFloorsRead } from '../../../lib/commercial.js';
	import { buildBrandLogisticsMap, resolveOrderLogisticsHandlers } from '../../../lib/logistics.js';

	let {
		ctx,
		form,
		order,
		priced,
		on_logistics_handlers,
		children
	}: {
		ctx: PageContext;
		form: FormState;
		order: Id<'orders'> | null;
		/** The caller reads the floor book: commercial terms and the pricing floors. */
		priced: boolean;
		/** Ordered distinct logistics handlers matched by the brands/products present in the order. */
		on_logistics_handlers: (handlers: readonly Id<'sys_user'>[]) => void;
		children: Snippet<[LineBook]>;
	} = $props();
	const day = ctx.clock('day');
	const isProduct = Schema.is(id_of('products'));
	const decodeDrafted = Schema.decodeUnknownOption(
		Schema.Array(Schema.Struct({ product: id_of('products') }))
	);
	// the products the form's unsaved lines name: a new order's, a new line's, or a stored line's changed one
	const drafted = $derived(
		Option.getOrElse(decodeDrafted(form.get('lines')), () => []).map((line) => line.product)
	);
	const pending = $derived([
		...new Set([
			...drafted,
			...(form.children['lines'] ?? []).flatMap((operation) => {
				const product =
					operation.action === 'create'
						? operation.values['product']
						: operation.action === 'update'
							? operation.set['product']
							: undefined;
				return isProduct(product) ? [product] : [];
			})
		])
	]);
	const deletedLineIds = $derived(
		new Set(
			(form.children['lines'] ?? []).flatMap((operation) =>
				operation.action === 'delete' ? [operation.id] : []
			)
		)
	);
	// the products the order's stored lines name (in line order, excluding pending deletions)
	const storedRead = $derived(
		order
			? ctx.query({
					order_lines: {
						where: { order: { eq: order } },
						fields: ['product'],
						order_by: { created_at: 'asc' },
						// fuselage-check:allow page-read-limit -- one order's lines, all of them: each product they name needs its unit and floor
						limit: 1000
					}
				})
			: null
	);
	const orderedProductIds = $derived.by(() => {
		const stored = (storedRead?.current?.order_lines.rows ?? [])
			.filter((line) => !deletedLineIds.has(line.id))
			.map((line) => line.product);
		return [...new Set([...stored, ...pending])];
	});
	const productsRead = $derived.by(() => {
		if (orderedProductIds.length === 0) return null;
		// fuselage-check:allow page-read-waterfall -- the products are those the order's stored lines name, which only the lines read tells
		return ctx.query({
			products: {
				where: { id: { in: orderedProductIds } },
				fields: ['unit', 'tax_rate', 'brand', 'brand_en'],
				limit: orderedProductIds.length
			}
		});
	});
	const brandLogisticsRead = $derived(
		ctx.catalog?.brand_logistics
			? ctx.query({
					brand_logistics: {
						fields: ['brand', 'logistics_handler'],
						// fuselage-check:allow page-read-limit -- the whole brand map, a short setting: a line's product may name any brand
						limit: 1000
					}
				})
			: null
	);
	const units = $derived(
		new Map((productsRead?.current?.products.rows ?? []).map((row) => [row.id, row.unit]))
	);
	const matchedLogisticsHandlers = $derived.by((): readonly Id<'sys_user'>[] => {
		const rows = productsRead?.current?.products.rows;
		if (!rows?.length) return [];
		const byId = new Map(rows.map((row) => [row.id, row]));
		const ordered = orderedProductIds.flatMap((pid) => {
			const p = byId.get(pid);
			return p ? [p] : [];
		});
		const brandMap = buildBrandLogisticsMap(
			brandLogisticsRead?.current?.brand_logistics.rows ?? []
		);
		return resolveOrderLogisticsHandlers(ordered, brandMap);
	});
	let lastAutoLogistics: Id<'sys_user'> | null = null;
	watch(
		[
			() => matchedLogisticsHandlers,
			() => form.locked('logistics_handler'),
			() => form.id<'sys_user'>('logistics_handler')
		],
		([handlers, locked, current]) => {
			on_logistics_handlers(handlers);
			if (locked) return;
			const first = handlers[0];
			if (first) {
				if (current === null || (current === lastAutoLogistics && !handlers.includes(current))) {
					lastAutoLogistics = first;
					form.set('logistics_handler', first);
				}
			} else if (current !== null && current === lastAutoLogistics) {
				lastAutoLogistics = null;
			}
		}
	);
	const sales = $derived(priced && form.get('direction') === 'sales');
	const warehouse = $derived(form.id<'warehouses'>('warehouse'));
	const currencyValue = $derived(form.get('currency'));
	const currency = $derived(isCurrency(currencyValue) ? currencyValue : null);
	const orderedOn = $derived.by(() => {
		const value = form.get('ordered_on');
		return (typeof value === 'string' ? PlainDate.parse(value) : undefined) ?? day.today;
	});
	const bookRead = $derived(
		sales
			? ctx.query({
					warehouses: {
						where: { id: { in: warehouse ? [warehouse] : [] } },
						fields: ['group_code'],
						limit: 1
					}
				})
			: null
	);
	const groupCode = $derived(bookRead?.current?.warehouses.rows[0]?.group_code ?? null);
	const products = $derived(storedRead === null || storedRead.current ? orderedProductIds : null);
	const scope = $derived(
		groupCode !== null && currency !== null && products?.length
			? { currency, group_code: groupCode, on: orderedOn, products }
			: null
	);
	// fuselage-check:allow page-read-waterfall -- the floors are of the warehouse's region and the lines' products, which only those reads name
	const rowsRead = $derived(scope ? ctx.query(orderFloorsRead(scope)) : null);
	const floors = $derived.by((): FloorBook | null => {
		if (!bookRead?.current || products === null) return null;
		const priced = rowsRead?.current?.products.rows ?? [];
		return {
			groups: groupCode === null ? [] : [groupCode],
			products: priced.map((product) => product.id),
			floors: priced.flatMap((product) => product.pricing_floors)
		};
	});
	const failure = $derived(
		productsRead?.error ??
			brandLogisticsRead?.error ??
			bookRead?.error ??
			storedRead?.error ??
			rowsRead?.error ??
			null
	);
	const book = $derived<LineBook>({
		group_code: groupCode,
		floors,
		units,
		error: failure
	});
</script>

{@render children(book)}
