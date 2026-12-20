<script lang="ts">
	import { BigDecimal, Effect, Schema } from 'effect';
	import type { Id } from '@norbital-ai/fuselage';
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { run } from '@norbital-ai/ui/effect';
	import { PrintValues } from '../../../../lib/print-details.js';
	import {
		create_values,
		EmptyState,
		Field,
		Icon,
		format,
		open_record,
		type InsertOf,
		Picker,
		RecordForm,
		Section,
		type RecordView,
		type FormState,
		type FieldEditor,
		type FieldView
	} from '@norbital-ai/ui';
	import { Grid, Inline, Stack } from '@norbital-ai/ui/layout';
	import OrderImpact from '../order-impact.svelte';
	import { orderImpact } from '../../../../lib/order-impact.svelte.js';
	import PrintDetails from '../../../../lib/ui/print-details.svelte';
	import UnitPriceInput from '../../../../lib/ui/unit-price-input.svelte';
	import UnitQuantityInput from '../../../../lib/ui/unit-quantity-input.svelte';
	import { contractKind, currentTemplate } from '../../../../lib/order-document/order-document.js';
	import { orderLocale } from '../../../../lib/order-trade.js';
	import {
		evaluateSalesLineFloor,
		floorFor,
		floorNetInUnit,
		quoteBelowFloor
	} from '../../../../lib/commercial.js';
	import {
		displayUnit,
		isKgUnit,
		plainDecimal,
		priceToDisplay
	} from '../../../../lib/unit-display.js';
	import { lineProductEditable } from '../../../../lib/order-review.js';
	import { orderAllows, orderFormLock } from '../../../../lib/order-state.js';
	let {
		view,
		ctx
	}: {
		view: RecordView<'order_lines'>;
		ctx: PageContext;
	} = $props();
	// a new line is opened from its order (`open_record`)
	const preset = create_values<InsertOf<'order_lines'>>();
	const parent = $derived(
		view.mode !== 'create' ? view.record.order : (view.values.order ?? preset.order)
	);
	const order = $derived(
		parent ? ctx.query({ orders: { where: { id: { eq: parent } }, limit: 1 } }) : null
	);
	const header = $derived(order?.current?.orders.rows[0]);
	/** The sales order whose cover is shown with a saved line. */
	const covered = $derived(
		view.mode !== 'create' && header?.direction === 'sales' && ctx.catalog?.stock_snapshots
			? header.id
			: null
	);
	const impact = orderImpact(ctx, () => (covered ? { order: covered, written: null } : null));
	const reviewed = $derived(view.mode !== 'create' && Boolean(view.record.$approval));
	const lineLock = $derived(header ? orderFormLock(header) : null);
	const pricingLocked = $derived(header != null && !orderAllows(header, 'edit'));
	const productLocked = $derived(!lineProductEditable(view.mode));
	let chosenProduct = $state<Id<'products'> | null>(null);
	const currency = $derived(view.mode !== 'create' ? view.record.currency : header?.currency);
	const selectedProductId = $derived(
		view.mode !== 'create'
			? view.record.product
			: (chosenProduct ?? view.values.product ?? preset.product ?? null)
	);
	const selectedProduct = $derived(
		view.mode === 'create' && selectedProductId
			? ctx.query({
					products: { where: { id: { eq: selectedProductId } }, fields: ['unit'], limit: 1 }
				})
			: null
	);
	const lineUnit = $derived(
		view.mode !== 'create'
			? view.record.unit
			: (selectedProduct?.current?.products.rows[0]?.unit ?? null)
	);
	// a line's print details belong to its order's current contract layout
	const layouts = ctx.query({
		document_templates: {
			where: { status: { eq: 'published' } },
			fields: ['kind', 'locale', 'status', 'version'],
			limit: 1000
		}
	});
	const layout = $derived(
		header &&
			(
				currentTemplate(
					layouts.current?.document_templates.rows ?? [],
					contractKind(header.direction),
					orderLocale(header.trade)
				) ??
				currentTemplate(
					layouts.current?.document_templates.rows ?? [],
					contractKind(header.direction),
					orderLocale(header.trade) === 'zh' ? 'en' : 'zh'
				)
			)?.id
	);
	// the floor a sales line is priced against, read as the order stands: its region's newest on or before the order date
	const bookRead = $derived(
		header?.direction === 'sales' && header.currency && ctx.catalog?.pricing_floors
			? ctx.query({
					warehouses: {
						where: { id: { in: header.warehouse ? [header.warehouse] : [] } },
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
	const floorRead = $derived(
		header && groupCode !== null && selectedProductId && bookRead
			? ctx.query({
					pricing_floors: {
						where: {
							product: { eq: selectedProductId },
							currency: { eq: header.currency },
							group_code: { eq: groupCode },
							effective_on: { lte: header.ordered_on }
						},
						fields: ['product', 'currency', 'group_code', 'effective_on', 'unit', 'floor_net'],
						order_by: { effective_on: 'desc' },
						limit: 1
					}
				})
			: null
	);
	const book = $derived.by(() => {
		const settings = bookRead?.current;
		if (!settings) return null;
		const rule = settings.commercial_settings.rows[0]?.floor_rule ?? 'warn';
		if (groupCode === null) return { rule, floors: [] };
		const floors = floorRead?.current?.pricing_floors.rows;
		return floors ? { rule, floors } : null;
	});
	// a read that failed is said, never shown as a line with no floor
	const readError = $derived(order?.error ?? bookRead?.error ?? floorRead?.error ?? null);
	const roundDisplay = (value: string | null, unit: string | null | undefined, abs = false) => {
		if (value === null) return null;
		const parsed = BigDecimal.fromString(value.trim());
		if (parsed._tag === 'None') return null;
		const scale = isKgUnit(unit) ? 2 : 4;
		const base = abs ? BigDecimal.abs(parsed.value) : parsed.value;
		return BigDecimal.format(BigDecimal.scale(BigDecimal.round(base, { scale }), scale));
	};
	/** The floor the line as typed meets, its signed difference, and what the floor rule does then. */
	function floorState(form: FormState) {
		const productId = form.id<'products'>('product');
		if (!book || !header || !productId) return null;
		const rule = book.rule;
		const unitValue = lineUnit ?? form.get('unit');
		const resolvedUnit = typeof unitValue === 'string' && unitValue !== '' ? unitValue : undefined;
		const rawPrice = form.get('unit_price');
		const rawDiscount = form.get('discount_pct');
		const rawTax = form.get('tax_rate');
		const evaluation = evaluateSalesLineFloor({
			order: header,
			groupCode,
			product: productId,
			unit: resolvedUnit,
			unitPrice: rawPrice == null ? null : String(rawPrice),
			discountPct: rawDiscount == null ? null : String(rawDiscount),
			taxRate: rawTax == null ? null : String(rawTax),
			floors: book.floors
		});
		const floor = evaluation.status === 'missing' ? undefined : evaluation.floor;
		const floorNet = evaluation.status === 'missing' ? null : evaluation.floorNet;
		const deltaNet =
			evaluation.status === 'below' || evaluation.status === 'met' ? evaluation.deltaNet : null;
		return {
			floor,
			displayFloorNet:
				floorNet !== null
					? roundDisplay(priceToDisplay(floorNet, resolvedUnit), resolvedUnit)
					: null,
			displayDeltaAbs:
				deltaNet !== null
					? roundDisplay(priceToDisplay(deltaNet, resolvedUnit), resolvedUnit, true)
					: null,
			displayFloorUnit: displayUnit(resolvedUnit ?? floor?.unit, ctx.locale),
			below: evaluation.status === 'below',
			rule,
			status: evaluation.status,
			flagged: evaluation.status === 'missing' || evaluation.status === 'below'
		};
	}
	const savedFloorState = $derived.by(() => {
		if (view.mode === 'create' || header?.direction !== 'sales') return null;
		const rec = view.record;
		const liveFloor = book
			? floorFor(
					header,
					groupCode,
					{ product: rec.product, ...(rec.unit ? { unit: rec.unit } : {}) },
					book.floors
				)
			: undefined;
		const liveFloorNet =
			liveFloor && rec.unit ? floorNetInUnit(liveFloor, rec.unit) : (liveFloor?.floor_net ?? null);
		const floorNet = book ? liveFloorNet : rec.floor_net;
		const floorOn = book ? (liveFloor?.effective_on ?? null) : rec.floor_on;
		if (floorNet === null) {
			return {
				status: 'missing' as const,
				displayFloorNet: null,
				displayDeltaAbs: null,
				displayFloorUnit: displayUnit(rec.unit, ctx.locale),
				floorOn
			};
		}
		const evaluated = evaluateSalesLineFloor({
			order: header,
			groupCode: '__saved__',
			product: rec.product,
			unit: rec.unit,
			unitPrice: rec.unit_price,
			discountPct: rec.discount_pct,
			taxRate: rec.tax_rate,
			floors: [
				{
					product: rec.product,
					currency: header.currency,
					group_code: '__saved__',
					effective_on: floorOn ?? header.ordered_on,
					unit: rec.unit,
					floor_net: floorNet
				}
			]
		});
		const below = quoteBelowFloor(
			{
				unit_price: rec.unit_price,
				discount_pct: rec.discount_pct,
				tax_rate: rec.tax_rate,
				floor_net: floorNet
			},
			header.tax_inclusive
		);
		const savedDeltaNet =
			evaluated.status === 'below' || evaluated.status === 'met' ? evaluated.deltaNet : null;
		return {
			status: below ? ('below' as const) : ('met' as const),
			displayFloorNet: roundDisplay(priceToDisplay(floorNet, rec.unit), rec.unit),
			displayDeltaAbs:
				savedDeltaNet !== null
					? roundDisplay(priceToDisplay(savedDeltaNet, rec.unit), rec.unit, true)
					: null,
			displayFloorUnit: displayUnit(rec.unit, ctx.locale),
			floorOn
		};
	});
	const values: Partial<InsertOf<'order_lines'>> = $derived(
		view.mode === 'create' ? { ...preset, ...view.values } : {}
	);
	let added = $state(0);

	const selectOrderProduct = Effect.fnUntraced(function* (
		form: FormState,
		field: FieldEditor,
		id: Id<'products'> | null,
		defaults: boolean = true
	) {
		field.on_change(id);
		if (!defaults) return;
		form.set('unit_price', null);
		form.set('tax_rate', null);
		if (id === null) return;
		const orderId = form.id<'orders'>('order');
		if (orderId === null) return;
		const oldPrice = form.get('unit_price'),
			oldTax = form.get('tax_rate');
		const current = () => form.id('product') === id && form.id('order') === orderId;
		yield* ctx
			.query({
				products: { where: { id: { eq: id } }, limit: 1 },
				orders: { where: { id: { eq: orderId } }, limit: 1 }
			})
			.pipe(
				Effect.tap(({ products, orders }) =>
					Effect.sync(() => {
						const productRow = products.rows[0],
							orderHeader = orders.rows[0];
						if (!current() || productRow === undefined || orderHeader === undefined) return;
						if (form.notice?.text === 'component.catalog_defaults_unavailable') form.notice = null;
						if (form.get('tax_rate') === oldTax)
							form.set(
								'tax_rate',
								productRow.tax_rate == null
									? null
									: plainDecimal(BigDecimal.fromStringUnsafe(String(productRow.tax_rate)))
							);
						if (form.get('unit_price') === oldPrice)
							form.set(
								'unit_price',
								orderHeader.direction === 'sales' && orderHeader.currency === productRow.currency
									? (productRow.unit_price?.toString() ?? null)
									: null
							);
					})
				),
				Effect.catch(() =>
					Effect.sync(() => {
						if (current())
							form.notice = { tone: 'danger', text: 'component.catalog_defaults_unavailable' };
					})
				)
			);
	});
	const printValuesOf = (raw: unknown): PrintValues | null =>
		Schema.is(PrintValues)(raw) ? raw : null;
</script>

{#snippet product(field: FieldEditor)}
	<Picker
		{ctx}
		of="products"
		id={field.id}
		value={field.form.id<'products'>('product')}
		where={{ active: { eq: true } }}
		disabled={field.disabled}
		invalid={Boolean(field.error)}
		on_change={(id) => {
			chosenProduct = id;
			void run(selectOrderProduct(field.form, field, id, view.mode === 'create'));
		}}
	/>
{/snippet}
{#snippet quantityEditor(field: FieldEditor)}
	<UnitQuantityInput
		{ctx}
		id={field.id}
		value={field.value}
		unit={lineUnit}
		on_change={field.on_change}
		disabled={field.disabled}
		invalid={Boolean(field.error)}
	/>
{/snippet}
{#snippet quantityView(field: FieldView)}
	<UnitQuantityInput {ctx} value={field.value} unit={lineUnit} readonly />
{/snippet}
{#snippet unitPrice(field: FieldEditor)}
	{@const state = floorState(field.form)}
	<Stack gap="xs">
		<UnitPriceInput
			{ctx}
			id={field.id}
			value={field.value}
			unit={lineUnit}
			on_change={field.on_change}
			{...currency ? { currency } : {}}
			disabled={field.disabled}
			invalid={Boolean(field.error) || Boolean(state?.flagged && state.rule === 'refuse')}
		/>
		{#if state}
			<Inline id={`${field.id}-floor`} align="center" gap="xs">
				{#if (state.status === 'met' || state.status === 'below') && state.displayDeltaAbs !== null}
					<Inline
						align="center"
						gap="xs"
						class={state.status === 'met'
							? 'text-xs font-medium tabular-nums text-success'
							: 'text-xs font-medium tabular-nums text-destructive'}
					>
						<Icon
							name={state.status === 'met' ? 'lucide:chevron-up' : 'lucide:chevron-down'}
							class="size-3.5 shrink-0"
						/>
						<span>
							{header?.currency}
							{format(
								{ kind: 'decimal', scale: isKgUnit(lineUnit) ? 2 : 4 },
								state.displayDeltaAbs,
								{ locale: ctx.locale }
							)}/{state.displayFloorUnit}
						</span>
					</Inline>
				{/if}
				<p
					class="text-xs tabular-nums"
					class:text-destructive={state.status === 'missing'}
					class:text-muted-foreground={state.status !== 'missing'}
				>
					{#if state.floor && state.displayFloorNet !== null}
						{ctx.t('component.quote_floor_minimum')}: {header?.currency}
						{format({ kind: 'decimal', scale: isKgUnit(lineUnit) ? 2 : 4 }, state.displayFloorNet, {
							locale: ctx.locale
						})}/{state.displayFloorUnit} · {state.floor.effective_on}
					{:else}
						{ctx.t('component.floor_none')}
					{/if}
					{#if state.flagged && state.rule !== 'warn'}
						· {ctx.t(`component.floor_rule_${state.rule}`)}
					{/if}
				</p>
			</Inline>
		{/if}
	</Stack>
{/snippet}
{#snippet unitPriceView(field: FieldView)}
	<Stack gap="xs">
		<UnitPriceInput
			{ctx}
			value={field.value}
			unit={lineUnit}
			{...currency ? { currency } : {}}
			readonly
		/>
		{#if savedFloorState}
			<Inline align="center" gap="xs">
				{#if (savedFloorState.status === 'met' || savedFloorState.status === 'below') && savedFloorState.displayDeltaAbs !== null}
					<Inline
						align="center"
						gap="xs"
						class={savedFloorState.status === 'met'
							? 'text-xs font-medium tabular-nums text-success'
							: 'text-xs font-medium tabular-nums text-destructive'}
					>
						<Icon
							name={savedFloorState.status === 'met' ? 'lucide:chevron-up' : 'lucide:chevron-down'}
							class="size-3.5 shrink-0"
						/>
						<span>
							{header?.currency}
							{format(
								{ kind: 'decimal', scale: isKgUnit(lineUnit) ? 2 : 4 },
								savedFloorState.displayDeltaAbs,
								{ locale: ctx.locale }
							)}/{savedFloorState.displayFloorUnit}
						</span>
					</Inline>
				{/if}
				{#if savedFloorState.displayFloorNet !== null}
					<span class="text-xs tabular-nums text-muted-foreground">
						{ctx.t('component.quote_floor_minimum')}: {header?.currency}
						{format(
							{ kind: 'decimal', scale: isKgUnit(lineUnit) ? 2 : 4 },
							savedFloorState.displayFloorNet,
							{ locale: ctx.locale }
						)}/{savedFloorState.displayFloorUnit}{#if savedFloorState.floorOn}
							· {savedFloorState.floorOn}{/if}
					</span>
				{:else}
					<span class="text-xs font-medium text-destructive">{ctx.t('component.floor_none')}</span>
				{/if}
			</Inline>
		{/if}
	</Stack>
{/snippet}
{#snippet printDetails(field: FieldEditor)}
	<PrintDetails
		{ctx}
		{layout}
		scope="line"
		mode="edit"
		value={printValuesOf(field.value)}
		on_change={field.on_change}
		id={field.id}
		disabled={field.disabled}
	/>
{/snippet}
{#snippet printDetailsView(field: FieldView)}
	<PrintDetails {ctx} {layout} scope="line" mode="readonly" value={printValuesOf(field.value)} />
{/snippet}
{#snippet cover()}
	<OrderImpact {ctx} {impact} />
{/snippet}
{#key added}
	<RecordForm
		{ctx}
		tabs={covered && !reviewed
			? [
					{
						name: 'impact',
						title: ctx.t('cover.impact.tab'),
						count: impact.short || null,
						body: cover
					}
				]
			: []}
		on_done={(o) => {
			if (view.mode !== 'create' || o.kind !== 'committed' || !o.records[0]) return;
			// a create its opener scopes stays open for the next one
			if (Object.keys(values).length > 0) added++;
			else open_record(view.model, o.records[0].id);
		}}
		view={view.mode === 'create' ? { ...view, values } : view}
		{...lineLock ? { lock: ctx.t(lineLock) } : {}}
	>
		<Section first name="line" icon="lucide:list" title={ctx.t('section.lines')}>
			{#if readError}<EmptyState variant="inset" tone="danger" title={readError.message} />{/if}
			<Grid gap="md" minimum="compact">
				<Field {ctx} name="product" editor={product} readonly={productLocked} />
				<Field
					{ctx}
					name="quantity"
					editor={quantityEditor}
					view={quantityView}
					readonly={pricingLocked}
				/>
				<Field
					{ctx}
					name="unit_price"
					editor={unitPrice}
					view={unitPriceView}
					readonly={pricingLocked}
				/>
				{#if covered}<Field {ctx} name="reserved" view={quantityView} readonly />{/if}
				<Field {ctx} name="discount_pct" readonly={pricingLocked} />
				<Field {ctx} name="tax_rate" readonly={pricingLocked} />
				<Field {ctx} name="packaging" />
				{#if header?.direction === 'sales'}<Field {ctx} name="purchase_order_no" />{/if}
				{#if layout}<Field
						{ctx}
						name="print_values"
						wide
						editor={printDetails}
						view={printDetailsView}
					/>{/if}
			</Grid>
		</Section>
		{#if covered && reviewed}
			<!-- while a change waits for approval, whoever decides sees at once whom the order makes short -->
			<Section name="cover" icon="lucide:package-check" title={ctx.t('cover.impact.tab')}>
				{@render cover()}
			</Section>
		{/if}
	</RecordForm>{/key}
