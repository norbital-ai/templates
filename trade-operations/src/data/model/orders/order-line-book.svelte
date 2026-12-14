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
		readonly error: { readonly message: string } | null;
	};
	export const isCurrency = (value: unknown): value is CurrencyCode =>
		typeof value === 'string' && value !== '' && value === value.toUpperCase();
</script>

<script lang="ts">
	// Reads only what the form's lines name: their products' units and floors, in its currency and warehouse region.
	import type { Snippet } from 'svelte';
	import { BigDecimal, Schema } from 'effect';
	import { plainDecimal } from '../../../lib/unit-display.js';
	import { id_of, PlainDate } from '@norbital-ai/fuselage';
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import type { FormState } from '@norbital-ai/ui';
	import { orderFloorsRead } from '../../../lib/commercial.js';

	let {
		ctx,
		form,
		order,
		priced,
		children
	}: {
		ctx: PageContext;
		form: FormState;
		order: Id<'orders'> | null;
		/** The caller reads the floor book: commercial terms and the pricing floors. */
		priced: boolean;
		children: Snippet<[LineBook]>;
	} = $props();
	const day = ctx.clock('day');
	const isProduct = Schema.is(id_of('products'));
	// the products the form's unsaved lines name: a new line's, or a stored line's changed one
	const pending = $derived([
		...new Set(
			(form.children['lines'] ?? []).flatMap((operation) => {
				const product =
					operation.action === 'create'
						? operation.values['product']
						: operation.action === 'update'
							? operation.set['product']
							: undefined;
				return isProduct(product) ? [product] : [];
			})
		)
	]);
	const unitsRead = $derived(
		pending.length
			? ctx.query({
					products: {
						where: { id: { in: pending } },
						fields: ['unit', 'tax_rate'],
						limit: pending.length
					}
				})
			: null
	);
	const units = $derived(
		new Map((unitsRead?.current?.products.rows ?? []).map((row) => [row.id, row.unit]))
	);
	// The inline grid uses the same VAT default as a standalone line. The existing unit
	// lookup already covers every selected SKU. A typed rate, including zero, wins.
	$effect(() => {
		const products = unitsRead?.current?.products.rows;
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
	// the distinct products the order's stored lines name
	const storedRead = $derived(
		sales && order
			? ctx.query({
					order_lines: {
						where: { order: { eq: order } },
						aggregate: { by: ['product'] },
						limit: 10_000
					}
				})
			: null
	);
	const groupCode = $derived(bookRead?.current?.warehouses.rows[0]?.group_code ?? null);
	const products = $derived(
		storedRead === null || storedRead.current
			? [
					...new Set([
						...(storedRead?.current?.order_lines.rows ?? []).map((bucket) => bucket.key.product),
						...pending
					])
				]
			: null
	);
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
		unitsRead?.error ?? bookRead?.error ?? storedRead?.error ?? rowsRead?.error ?? null
	);
	const book = $derived<LineBook>({
		rule: bookRead?.current?.commercial_settings.rows[0]?.floor_rule ?? 'warn',
		group_code: groupCode,
		floors,
		units,
		error: failure
	});
</script>

{@render children(book)}
