<script lang="ts">
	import { BigDecimal, Effect } from 'effect';
	import type { Id } from '@norbital-ai/fuselage';
	import type { ModelPageContext, ModelRecordView } from '@norbital-ai/fuselage/page';
	import { run } from '@norbital-ai/ui/effect';
	import {
		create_values,
		EmptyState,
		Field,
		Icon,
		format,
		type InsertOf,
		Picker,
		RecordForm,
		Section,
		type FormState,
		type FieldEditor,
		type FieldView
	} from '@norbital-ai/ui';
	import { Grid, Inline, Stack } from '@norbital-ai/ui/layout';
	import OrderImpact from '../order-impact.svelte';
	import PurchaseOrderLinkPicker, {
		type PurchaseOrderLinkDraft
	} from '../purchase-order-link-picker.svelte';
	import {
		formatKingdeePurchaseLinks,
		purchaseOrderRef,
		resolvePurchaseLinkInfo,
		splitKingdeePurchaseRefs
	} from '../../../../service/purchase_link/+service.js';
	import { orderImpact } from '../../../../lib/order-impact.svelte.js';
	import UnitPriceInput from '../../../../lib/ui/unit-price-input.svelte';
	import UnitQuantityInput from '../../../../lib/ui/unit-quantity-input.svelte';
	import {
		evaluateSalesLineFloor,
		floorFor,
		floorNetInUnit,
		quoteBelowFloor
	} from '../../../../service/commercial/+service.js';
	import {
		displayUnit,
		isKgUnit,
		plainDecimal,
		priceToDisplay
	} from '../../../../service/quantities/+service.js';
	import { lineProductEditable } from '../../../../service/order_review/+service.js';
	import { orderAllows, orderFormLock } from '../../../../service/order_state/+service.js';
	let {
		view,
		ctx
	}: {
		view: ModelRecordView<'order_lines'>;
		ctx: ModelPageContext<'order_lines'>;
	} = $props();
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
	const commercialView = $derived(mode.kind === 'commercial' ? view.for(mode.ctx) : null);
	const commercialRec = $derived(
		commercialView !== null && commercialView.mode !== 'create' ? commercialView.record : null
	);
	const poReadCtx = $derived(
		ctx.for(
			'manager',
			'finance',
			'sales_all_orders',
			'procurement',
			'procurement_all_orders',
			'$approval'
		)
	);
	const linksCtx = $derived(ctx.with({ query: { order_line_purchase_links: 'default' } }));
	const floorsCtx = $derived(
		ctx.with({
			query: { warehouses: 'row', commercial_settings: 'default', pricing_floors: 'book' }
		})
	);
	// a new line is opened from its order
	const preset = create_values<InsertOf<'order_lines'>>();
	const parent = $derived(
		view.mode !== 'create' ? view.record.order : (view.values.order ?? preset.order)
	);
	const order = $derived(
		parent && mode.kind === 'commercial'
			? mode.ctx.query.orders({ name: 'row', where: { id: { eq: parent } }, limit: 1 })
			: null
	);
	const header = $derived(order?.current?.rows[0]);
	const linkedPoId = $derived(commercialRec?.purchase_order ?? null);
	const linkedPoRead = $derived(
		linkedPoId && poReadCtx !== null
			? poReadCtx.query.orders({
					name: 'default',
					omit: [
						'owner',
						'party',
						'ledger',
						'payment_terms',
						'contact',
						'warehouse',
						'groups',
						'transactions',
						'amendments'
					],
					where: { id: { eq: linkedPoId } },
					limit: 1
				})
			: null
	);
	const savedLinksRead = $derived(
		view.mode !== 'create' && linksCtx !== null
			? linksCtx.query.order_line_purchase_links({
					name: 'default',
					where: { sales_line: { eq: view.record.id } },
					order_by: { created_at: 'asc' },
					limit: 50
				})
			: null
	);
	let editedLinks = $state.raw<readonly PurchaseOrderLinkDraft[] | null>(null);
	const initialLinks = $derived.by((): readonly PurchaseOrderLinkDraft[] => {
		const rows = savedLinksRead?.current?.rows ?? [];
		if (rows.length > 0) {
			return rows.map((entry) => ({
				id: entry.id,
				purchase_order: entry.purchase_order?.id ?? null,
				purchase_order_line: entry.purchase_order_line?.id ?? null,
				external_po_no: entry.external_po_no ?? null,
				allocated_qty: entry.allocated_qty ?? '',
				label: entry.purchase_order
					? purchaseOrderRef(entry.purchase_order)
					: (entry.external_po_no ?? '')
			}));
		}
		if (commercialRec?.purchase_order) {
			const po = linkedPoRead?.current?.rows[0];
			return [
				{
					purchase_order: commercialRec.purchase_order,
					purchase_order_line: commercialRec.purchase_order_line,
					external_po_no: null,
					allocated_qty: '',
					label: po
						? purchaseOrderRef(po)
						: (commercialRec.purchase_order_no ?? commercialRec.purchase_order)
				}
			];
		}
		const rawNo = view.mode !== 'create' ? view.record.purchase_order_no : null;
		return splitKingdeePurchaseRefs(rawNo).map((token) => ({
			purchase_order: null,
			purchase_order_line: null,
			external_po_no: token,
			allocated_qty: '',
			label: token
		}));
	});
	const reservable = $derived(view.mode !== 'create' && header?.direction === 'sales');
	/** The sales order whose effect on the others stands with the line, while a change of it waits for approval. */
	const weighed = $derived(
		reservable && view.mode !== 'create' && view.record.$approval ? (header?.id ?? null) : null
	);
	const impact = orderImpact(ctx, () =>
		weighed ? { order: weighed, direction: 'sales', written: null } : null
	);
	const lineLock = $derived(header ? orderFormLock(header) : null);
	const pricingLocked = $derived(header != null && !orderAllows(header, 'edit'));
	const productLocked = $derived(!lineProductEditable(view.mode));
	let chosenProduct = $state<Id<'products'> | null>(null);
	const currency = $derived(commercialRec?.currency ?? header?.currency);
	const selectedProductId = $derived(
		view.mode !== 'create'
			? view.record.product
			: (chosenProduct ?? view.values.product ?? preset.product ?? null)
	);
	const selectedProduct = $derived(
		view.mode === 'create' && selectedProductId && mode.kind === 'commercial'
			? mode.ctx.query.products({ name: 'row', where: { id: { eq: selectedProductId } }, limit: 1 })
			: null
	);
	const lineUnit = $derived(
		view.mode !== 'create' ? view.record.unit : (selectedProduct?.current?.rows[0]?.unit ?? null)
	);
	// the floor a sales line is priced against, read as the order stands: its region's newest on or before the order date
	const priced = $derived(
		header?.direction === 'sales' && header.currency && floorsCtx !== null ? header : null
	);
	const regionRead = $derived.by(() => {
		if (!priced || floorsCtx === null) return null;
		// fuselage-check:allow page-read-waterfall -- the book is of the order's warehouse region, which only the order read names
		return floorsCtx.query.warehouses({
			name: 'row',
			where: { id: { in: priced.warehouse ? [priced.warehouse] : [] } },
			limit: 1
		});
	});
	const settingsRead = $derived.by(() => {
		if (!priced || floorsCtx === null) return null;
		// fuselage-check:allow page-read-waterfall -- the rule matters to a sales order alone, which only the order read tells
		return floorsCtx.query.commercial_settings({
			name: 'default',
			where: { code: { eq: 'default' } },
			limit: 1
		});
	});
	const groupCode = $derived(regionRead?.current?.rows[0]?.group_code ?? null);
	const floorRead = $derived.by(() => {
		if (!priced || floorsCtx === null || groupCode === null || !selectedProductId) return null;
		// fuselage-check:allow page-read-waterfall -- the floor in force is of the order's currency, date and warehouse region, which only those reads name
		return floorsCtx.query.pricing_floors({
			name: 'book',
			where: {
				product: { eq: selectedProductId },
				currency: { eq: priced.currency },
				group_code: { eq: groupCode },
				effective_on: { lte: priced.ordered_on }
			},
			order_by: { effective_on: 'desc' },
			limit: 1
		});
	});
	const book = $derived.by(() => {
		const settings = settingsRead?.current;
		if (!settings || !regionRead?.current) return null;
		const rule = settings.rows[0]?.floor_rule ?? 'warn';
		if (groupCode === null) return { rule, floors: [] };
		const floors = floorRead?.current?.rows;
		return floors ? { rule, floors } : null;
	});
	// a read that failed is said, never shown as a line with no floor
	const readError = $derived(
		order?.error ?? regionRead?.error ?? settingsRead?.error ?? floorRead?.error ?? null
	);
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
			rule: book.rule,
			status: evaluation.status,
			flagged: evaluation.status === 'missing' || evaluation.status === 'below'
		};
	}
	const savedFloorState = $derived.by(() => {
		if (commercialRec === null || header?.direction !== 'sales') return null;
		const rec = commercialRec;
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
		defaults: boolean
	) {
		field.on_change(id);
		if (!defaults) return;
		form.set('unit_price', null);
		form.set('tax_rate', null);
		if (id === null) return;
		const orderId = form.id<'orders'>('order');
		if (orderId === null) return;
		const oldTax = form.get('tax_rate');
		const current = () => form.id('product') === id && form.id('order') === orderId;
		if (mode.kind !== 'commercial') return;
		yield* mode.ctx.query.products({ name: 'row', where: { id: { eq: id } }, limit: 1 }).pipe(
			Effect.tap((products) =>
				Effect.sync(() => {
					const productRow = products.rows[0];
					if (!current() || productRow === undefined) return;
					if (form.notice?.text === 'component.catalog_defaults_unavailable') form.notice = null;
					if (form.get('tax_rate') === oldTax)
						form.set(
							'tax_rate',
							productRow.tax_rate == null
								? null
								: plainDecimal(BigDecimal.fromStringUnsafe(String(productRow.tax_rate)))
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
<!-- how far the price stands above or below its floor -->
{#snippet delta(floor: {
	readonly status: string;
	readonly displayDeltaAbs: string | null;
	readonly displayFloorUnit: string;
})}
	{#if (floor.status === 'met' || floor.status === 'below') && floor.displayDeltaAbs !== null}
		<Inline
			align="center"
			gap="xs"
			class={floor.status === 'met'
				? 'text-xs font-medium tabular-nums text-success'
				: 'text-xs font-medium tabular-nums text-destructive'}
		>
			<Icon
				name={floor.status === 'met' ? 'lucide:chevron-up' : 'lucide:chevron-down'}
				class="size-3.5 shrink-0"
			/>
			<span>
				{header?.currency}
				{format({ kind: 'decimal', scale: isKgUnit(lineUnit) ? 2 : 4 }, floor.displayDeltaAbs, {
					locale: ctx.locale
				})}/{floor.displayFloorUnit}
			</span>
		</Inline>
	{/if}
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
				{@render delta(state)}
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
				{@render delta(savedFloorState)}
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
{#snippet purchaseOrderEditor(field: FieldEditor)}
	<PurchaseOrderLinkPicker
		{ctx}
		product={selectedProductId}
		links={editedLinks ?? initialLinks}
		disabled={field.disabled}
		on_change={(next) => {
			editedLinks = next;
			const primary = next.find((entry) => entry.purchase_order !== null) ?? null;
			const formattedNo = formatKingdeePurchaseLinks(
				next.map((entry) => ({ external_po_no: entry.label }))
			);
			field.form.set('purchase_order', primary?.purchase_order ?? null);
			field.form.set('purchase_order_line', primary?.purchase_order_line ?? null);
			field.on_change(formattedNo);
			const existing = savedLinksRead?.current?.rows ?? [];
			const keptIds = new Set(next.flatMap((entry) => (entry.id ? [entry.id] : [])));
			const ops = [
				...existing
					.filter((row) => !keptIds.has(row.id))
					.map((row) => ({ action: 'delete' as const, id: row.id, revision: row.revision })),
				...next
					.filter((entry) => entry.id === undefined)
					.map((entry) => ({
						action: 'create' as const,
						values: {
							...(entry.purchase_order ? { purchase_order: entry.purchase_order } : {}),
							...(entry.purchase_order_line
								? { purchase_order_line: entry.purchase_order_line }
								: {}),
							...(entry.purchase_order === null
								? { external_po_no: entry.external_po_no?.trim() || entry.label.trim() }
								: {}),
							...(entry.allocated_qty.trim() !== ''
								? { allocated_qty: entry.allocated_qty.trim() }
								: {})
						}
					})),
				...next.flatMap((entry) => {
					if (entry.id === undefined) return [];
					const prev = existing.find((row) => row.id === entry.id);
					if (!prev) return [];
					const nextQty = entry.allocated_qty.trim() || null;
					if ((prev.allocated_qty ?? null) === nextQty) return [];
					return [
						{
							action: 'update' as const,
							id: prev.id,
							revision: prev.revision,
							set: { allocated_qty: nextQty }
						}
					];
				})
			];
			field.form.queue_children('purchase_links', ops);
		}}
	/>
{/snippet}
{#snippet purchaseOrderView(field: FieldView)}
	{@const po = linkedPoRead?.current?.rows[0] ?? null}
	{@const poLines = po
		? po.lines.flatMap((l) =>
				l.product
					? [
							{
								id: l.id,
								product: l.product.id,
								unit_price: l.unit_price,
								currency: l.currency,
								unit: l.unit
							}
						]
					: []
			)
		: undefined}
	{@const matchedLine = commercialRec?.purchase_order_line
		? (poLines?.find((l) => l.id === commercialRec.purchase_order_line) ?? null)
		: null}
	{@const info =
		view.mode !== 'create'
			? resolvePurchaseLinkInfo({
					product: view.record.product,
					purchase_order_no: view.record.purchase_order_no,
					purchase_order: po
						? {
								id: po.id,
								number: po.number,
								ordered_on: po.ordered_on,
								currency: po.currency,
								kingdee: po.kingdee,
								lines: poLines
							}
						: null,
					purchase_order_line: matchedLine,
					purchase_links: savedLinksRead?.current?.rows ?? null
				})
			: {
					poId: null,
					poNumber: typeof field.value === 'string' ? field.value : null,
					poDate: null,
					poUnitPrice: null,
					poCurrency: null,
					poUnit: null,
					multiplePrices: false,
					links: []
				}}
	<Stack gap="xs">
		<span class="font-mono text-sm">{info.poNumber ?? '—'}</span>
		{#if info.poDate || info.poUnitPrice}
			<span class="text-xs tabular-nums text-muted-foreground">
				{[
					info.poUnitPrice !== null
						? `${ctx.t('orders.po_link.unit_price')}: ${info.poCurrency ? `${info.poCurrency} ` : ''}${format({ kind: 'decimal', scale: isKgUnit(info.poUnit ?? lineUnit) ? 2 : 4 }, priceToDisplay(info.poUnitPrice, info.poUnit ?? lineUnit) ?? info.poUnitPrice, { locale: ctx.locale })}`
						: null,
					info.poDate
						? `${ctx.t('orders.po_link.date')}: ${format({ kind: 'date' }, info.poDate, { locale: ctx.locale })}`
						: null
				]
					.filter(Boolean)
					.join(' · ')}
			</span>
		{/if}
	</Stack>
{/snippet}
{#key added}
	<RecordForm
		{ctx}
		on_done={(o) => {
			if (view.mode !== 'create' || o.kind !== 'committed' || !o.records[0]) return;
			// a create its opener scopes stays open for the next one
			if (Object.keys(values).length > 0) added++;
			else ctx.open('order_lines', o.records[0].id);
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
				<Field {ctx} name="packaging" />
				{#if reservable}<Field {ctx} name="reserved" view={quantityView} readonly />{/if}
				<Field
					{ctx}
					name="unit_price"
					editor={unitPrice}
					view={unitPriceView}
					readonly={pricingLocked}
				/>
				<Field {ctx} name="discount_pct" readonly={pricingLocked} />
				<Field {ctx} name="tax_rate" readonly={pricingLocked} />
				{#if header?.direction === 'purchasing'}
					<Field {ctx} name="estimated_payment_date" />
				{/if}
				{#if header?.direction === 'sales'}
					<Field
						{ctx}
						name="purchase_order_no"
						editor={purchaseOrderEditor}
						view={purchaseOrderView}
					/>
				{/if}
			</Grid>
		</Section>
		{#if weighed}
			<!-- while a change waits for approval, whoever decides sees at once whom the order makes short -->
			<Section name="cover" icon="lucide:package-check" title={ctx.t('cover.impact.tab')}>
				<OrderImpact {ctx} {impact} />
			</Section>
		{/if}
	</RecordForm>{/key}
