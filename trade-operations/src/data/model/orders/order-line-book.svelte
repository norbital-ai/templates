<script lang="ts" module>
	import type { CurrencyCode, Id } from '@norbital-ai/fuselage';
	import type { FloorBook } from '../../../service/commercial/+service.js';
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
	import { Schema } from 'effect';
	import { id_of, PlainDate } from '@norbital-ai/fuselage';
	import type { ModelPageContext } from '@norbital-ai/fuselage/page';
	import type { FormState } from '@norbital-ai/ui';
	import { watch } from '@norbital-ai/ui/behaviors';
	import { brandHandlers, logisticsAssignments } from '../../../service/order_review/+service.js';
	import { orderFloors } from '../../../lib/order-floors.svelte.js';

	let {
		ctx,
		form,
		order,
		priced,
		on_logistics_handlers,
		children
	}: {
		ctx: ModelPageContext<'orders'>;
		form: FormState;
		order: Id<'orders'> | null;
		/** The caller reads the floor book: commercial terms and the pricing floors. */
		priced: boolean;
		/** Who in logistics handles the brands on the order, whoever handles most of them first. */
		on_logistics_handlers: (handlers: readonly Id<'sys_user'>[]) => void;
		children: Snippet<[LineBook]>;
	} = $props();
	const day = ctx.clock('day');
	const isProduct = Schema.is(id_of('products'));
	// the products the form's unsaved lines name: a new order's, a new line's, or a stored line's changed one
	const pending = $derived([
		...new Set([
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
			? ctx.query.order_lines({
					name: 'brands',
					where: { order: { eq: order } },
					order_by: { created_at: 'asc' },
					// fuselage-check:allow page-read-limit -- one order's lines, all of them: each product they name needs its unit and floor
					limit: 1000
				})
			: null
	);
	const orderedProductIds = $derived.by(() => {
		const stored = (storedRead?.current?.rows ?? [])
			.filter((line) => !deletedLineIds.has(line.id))
			.flatMap((line) => line.product?.id ?? []);
		return [...new Set([...stored, ...pending])];
	});
	const mode = $derived(
		ctx.match({
			commercial: [
				'admin',
				'manager',
				'finance',
				'sales',
				'sales_all_orders',
				'procurement',
				'procurement_all_orders',
				'$approval'
			],
			logistics: ['logistics']
		})
	);
	const productsRead = $derived.by(() => {
		if (orderedProductIds.length === 0) return null;
		// fuselage-check:allow page-read-waterfall -- the products are those the order's stored lines name, which only the lines read tells
		return mode.kind === 'commercial'
			? mode.ctx.query.products({
					name: 'row',
					where: { id: { in: orderedProductIds } },
					limit: orderedProductIds.length
				})
			: mode.ctx.query.products({
					name: 'logistics',
					where: { id: { in: orderedProductIds } },
					limit: orderedProductIds.length
				});
	});
	const assignmentsRead = $derived.by(() => {
		if (orderedProductIds.length === 0) return null;
		// fuselage-check:allow page-read-waterfall -- nobody handles an order of no product, which only the lines read tells
		return ctx.query.brand_assignments(logisticsAssignments);
	});
	const units = $derived(
		new Map((productsRead?.current?.rows ?? []).map((row) => [row.id, row.unit]))
	);
	const matchedLogistics = $derived.by((): ReturnType<typeof brandHandlers> => {
		const products = productsRead?.current;
		const assignments = assignmentsRead?.current;
		if (!products || !assignments) return { all: [], lead: null };
		const brandOf = new Map<string, Id<'brands'> | null>(
			products.rows.map((row) => [
				row.id,
				typeof row.brand === 'string' ? row.brand : (row.brand?.id ?? null)
			])
		);
		return brandHandlers(
			orderedProductIds.map((id) => brandOf.get(id) ?? null),
			assignments.rows
		);
	});
	let lastAutoLogistics: Id<'sys_user'> | null = null;
	watch(
		[
			() => matchedLogistics,
			() => form.locked('logistics_handler'),
			() => form.id<'sys_user'>('logistics_handler')
		],
		([{ all, lead }, locked, current]) => {
			on_logistics_handlers(all);
			if (locked) return;
			// with nobody to offer, the person already there stays, as a choice of the writer's own
			if (all.length === 0) {
				lastAutoLogistics = null;
				return;
			}
			if (current === null ? lead === null : current !== lastAutoLogistics || all.includes(current))
				return;
			lastAutoLogistics = lead;
			form.set('logistics_handler', lead);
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
	const products = $derived(storedRead === null || storedRead.current ? orderedProductIds : null);
	// fuselage-check:allow page-read-waterfall -- the floors are of the products the order's stored lines name, which only the lines read tells
	const priceBook = orderFloors(ctx, () =>
		sales ? { warehouse, currency, on: orderedOn, products } : null
	);
	const failure = $derived(productsRead?.error ?? storedRead?.error ?? priceBook.error);
	const book = $derived<LineBook>({
		group_code: priceBook.group_code,
		floors: priceBook.book,
		units,
		error: failure
	});
</script>

{@render children(book)}
