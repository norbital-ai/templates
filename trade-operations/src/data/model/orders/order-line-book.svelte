<script lang="ts" module>
	import type { CurrencyCode, Id, Row } from '@norbital-ai/fuselage';
	type Floor = Pick<
		Row<'pricing_floors'>,
		'product' | 'currency' | 'group_code' | 'effective_on' | 'unit' | 'floor_net'
	>;
	/** What an order's line grid prices against, as its form stands. */
	export type LineBook = {
		readonly rule: Row<'commercial_settings'>['floor_rule'] | 'warn';
		/** The warehouse's region: no floor applies without one. */
		readonly group_code: string | null;
		/** Each product's newest floor on or before the order date; `null` while it loads. */
		readonly floors: readonly Floor[] | null;
		/** The unit of a product an unsaved line names (a stored line keeps its own). */
		readonly units: ReadonlyMap<string, string | null>;
		/** Ordered distinct logistics handlers matched by the brands/products present in the order. */
		readonly matchedLogisticsHandlers: readonly Id<'sys_user'>[];
		readonly error: { readonly message: string } | null;
	};
	export const isCurrency = (value: unknown): value is CurrencyCode =>
		typeof value === 'string' && value !== '' && value === value.toUpperCase();
</script>

<script lang="ts">
	// Reads only what the form's lines name: their products' units and floors, in its currency and warehouse region.
	import type { Snippet } from 'svelte';
	import { BigDecimal, Option, Schema } from 'effect';
	import { plainDecimal } from '../../../lib/unit-display.js';
	import { id_of, PlainDate } from '@norbital-ai/fuselage';
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import type { FormState } from '@norbital-ai/ui';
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
		on_logistics_handlers?: (handlers: readonly Id<'sys_user'>[]) => void;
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
	const productsRead = $derived(
		orderedProductIds.length
			? ctx.query({
					products: {
						where: { id: { in: orderedProductIds } },
						fields: ['unit', 'tax_rate', 'brand', 'brand_en', 'logistics_handler'],
						limit: orderedProductIds.length
					}
				})
			: null
	);
	const brandLogisticsRead = $derived(
		ctx.catalog?.brand_logistics
			? ctx.query({
					brand_logistics: {
						fields: ['brand', 'logistics_handler'],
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
	$effect(() => {
		on_logistics_handlers?.(matchedLogisticsHandlers);
		if (form.locked('logistics_handler')) return;
		const current = form.id<'sys_user'>('logistics_handler');
		const first = matchedLogisticsHandlers[0];
		if (first) {
			if (
				current === null ||
				(current === lastAutoLogistics && !matchedLogisticsHandlers.includes(current))
			) {
				lastAutoLogistics = first;
				form.set('logistics_handler', first);
			}
		} else if (current !== null && current === lastAutoLogistics) {
			lastAutoLogistics = null;
		}
	});
	// The inline grid uses the same VAT default as a standalone line. The existing unit
	// lookup already covers every selected SKU. A typed rate, including zero, wins.
	$effect(() => {
		const products = productsRead?.current?.products.rows;
		if (!products?.length) return;
		const rates = new Map(products.map((row) => [row.id, row.tax_rate]));
		for (const [key, child] of form.child_forms) {
			if (!key.startsWith('lines:') || child.mode !== 'create' || child.locked('tax_rate'))
				continue;
			const product = child.id<'products'>('product');
			const rate = product ? rates.get(product) : null;
			if (rate != null && child.get('tax_rate') == null)
				child.set('tax_rate', plainDecimal(BigDecimal.fromStringUnsafe(String(rate))));
		}
	});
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
					},
					commercial_settings: {
						where: { code: { eq: 'default' } },
						fields: ['floor_rule'],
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
	const rowsRead = $derived(scope ? ctx.query(orderFloorsRead(scope)) : null);
	const floors = $derived.by((): readonly Floor[] | null => {
		if (!bookRead?.current || products === null) return null;
		if (!scope) return [];
		return rowsRead?.current?.products.rows.flatMap((product) => product.pricing_floors) ?? null;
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
		rule: bookRead?.current?.commercial_settings.rows[0]?.floor_rule ?? 'warn',
		group_code: groupCode,
		floors,
		units,
		matchedLogisticsHandlers,
		error: failure
	});
</script>

{@render children(book)}
