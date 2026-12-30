<script lang="ts">
	import { ConnectionBadge, type PageContext } from '@norbital-ai/fuselage/page';
	let { ctx, direction }: { ctx: PageContext; direction: 'sales' | 'purchasing' } = $props();
	import { Effect, Schema } from 'effect';
	import {
		Badge,
		Button,
		Combobox,
		Dialog,
		EmptyState,
		format,
		label,
		open_record,
		sum_money,
		Table,
		Tooltip,
		type Row
	} from '@norbital-ai/ui';
	import { PersistedState } from '@norbital-ai/ui/behaviors';
	import { AppShell, Inline } from '@norbital-ai/ui/layout';
	import { id_of, type Id } from '@norbital-ai/fuselage';
	import { ledgerBlocked, ledgersRead } from '../../integration/kingdee/ledger.js';
	import OrderStatusBadge from './order-status-badge.svelte';
	import OverlayFailure from './overlay-failure.svelte';
	import type { OrderPreviewMode } from '../order-document/order-document.js';
	import { isMessageKey } from '../message-key.js';
	import {
		orderSetup,
		orderMapping,
		orderSetupMessage
	} from '../../integration/kingdee/configuration.js';
	import type { ActFailure, ProtocolFailed } from '@norbital-ai/fuselage/errors';
	import { PlainDate } from '@norbital-ai/fuselage';
	import { periodRange, periodSteps, type Period } from '../../service/period/+service.js';

	const linkDrafts = <Draft, Linked>(
		drafts: readonly Draft[],
		link: (drafts: readonly Draft[]) => Effect.Effect<Linked, ActFailure | ProtocolFailed>
	) =>
		link(drafts).pipe(
			Effect.map((linked) => ({ linked, unlinked: [] })),
			Effect.catchTag(['ActRefused', 'ActConflict'], () =>
				Effect.map(
					Effect.partition(drafts, (draft) =>
						Effect.mapError(link([draft]), (failure) => ({ draft, failure }))
					),
					([linked, unlinked]) => ({ linked: linked[0], unlinked })
				)
			)
		);

	const PeriodSchema = Schema.Struct({
		step: Schema.Literals(periodSteps),
		on: Schema.NullOr(
			Schema.declare(
				(value): value is PlainDate => typeof value === 'string' && PlainDate.parse(value) === value
			)
		)
	});
	import {
		orderScopes,
		orderTotals,
		ordersIn,
		type OrderScope
	} from '../../service/order_trade/+service.js';
	import { orderTotalsReads } from '../../service/order_trade/io.js';
	import {
		orderShortages,
		type Delivery,
		type OrderShortageSummary
	} from '../../service/projection/+service.js';
	import { stockProjection } from '../../service/stock_availability/+service.js';
	import { deliveredByLine } from '../../service/order_fulfillment/+service.js';
	import {
		resolvePurchaseLinkInfo,
		summarizeOrderPurchaseLinks
	} from '../../service/purchase_link/+service.js';
	import { displayUnit, isKgUnit, priceToDisplay } from '../../service/quantities/+service.js';
	import { shownText, shownUnit, stockReadFor } from '../cover.js';
	import { batchOrderFloors } from '../order-floors.svelte.js';
	import { purchaseOrderOf, purchaseOrdersNamed } from '../purchase-orders.js';
	import PeriodPicker from './period-picker.svelte';
	import ReportScope from './report-scope.svelte';
	import OrderTotals from './order-totals.svelte';
	import OrderLinesSubtable, { inlineLinesOf, isLateOrder } from './order-lines-subtable.svelte';

	const isProductId = Schema.is(id_of('products'));
	const isOrderId = Schema.is(id_of('orders'));
	const isWarehouseId = Schema.is(id_of('warehouses'));
	const poSummaryCache = new WeakMap<object, ReturnType<typeof summarizeOrderPurchaseLinks>>();
	const poSummaryOf = (row: Row) => {
		const cached = poSummaryCache.get(row);
		if (cached !== undefined) return cached;
		const next = summarizeOrderPurchaseLinks(inlineLinesOf(row));
		poSummaryCache.set(row, next);
		return next;
	};
	const actor = $derived(ctx.actor?.kind === 'member' ? ctx.actor : null);
	const canCreate = (dir: 'sales' | 'purchasing') =>
		ctx.catalog?.orders?.create &&
		(actor?.admin ||
			ctx.policies.includes('manager') ||
			ctx.policies.includes(dir === 'sales' ? 'sales' : 'procurement'));
	const ledgers = $derived(
		ctx.catalog?.sys_integration ? ctx.query.sys_integration(ledgersRead) : null
	);
	// one connected ledger takes orders; with none, the one that failed says why
	const kingdeeBlocked = $derived.by(() => {
		const rows = ledgers?.current?.rows;
		if (!rows) return null;
		return ledgerBlocked(
			ctx,
			rows.find(({ state }) => state === 'connected') ??
				rows.find(({ state }) => state === 'error') ??
				rows[0]
		);
	});
	const commercial = $derived(ctx.catalog?.orders?.query === undefined);
	const showSalesPoColumns = $derived(commercial && Boolean(ctx.catalog?.source_purchase_orders));
	const lineFields = [
		'id',
		'product',
		'product_name',
		'product_spec',
		'quantity',
		'unit',
		'shipped_quantity',
		'line_closed',
		'reserved'
	];
	const orderInclude = $derived({
		lines: {
			fields: commercial
				? [
						...lineFields,
						'unit_price',
						'discount_pct',
						'tax_rate',
						'total',
						'currency',
						...(direction === 'purchasing' ? ['estimated_payment_date'] : []),
						...(direction === 'sales'
							? ['purchase_order', 'purchase_order_line', 'purchase_order_no']
							: [])
					]
				: lineFields,
			order_by: [{ created_at: 'asc' }, { id: 'asc' }],
			limit: 200
		},
		'lines.packaging': { fields: ['name'] },
		'lines.group': { fields: ['estimated_delivery_date'] },
		...(direction === 'sales' && showSalesPoColumns
			? {
					'lines.purchase_order': {
						fields: ['number', 'ordered_on', 'currency', 'kingdee']
					},
					'lines.purchase_order_line': {
						fields: ['product', 'unit_price', 'currency', 'unit']
					},
					'lines.purchase_links': {
						fields: ['id', 'external_po_no', 'allocated_qty'],
						limit: 20
					},
					'lines.purchase_links.purchase_order': {
						fields: ['number', 'ordered_on', 'currency', 'kingdee']
					},
					'lines.purchase_links.purchase_order_line': {
						fields: ['product', 'unit_price', 'currency', 'unit']
					}
				}
			: {})
	});
	// one period for both sides, by the date each order was signed, kept with the viewer: every order until one is picked
	const day = ctx.clock('day');
	const period = new PersistedState<Period>(
		'trade:orders-period',
		{ step: 'all', on: null },
		{ schema: PeriodSchema }
	);
	const range = $derived(periodRange(period.current, day.today));
	// what is still open, each time the page opens
	let scope = $state<OrderScope>('active');
	let onlyAtRisk = $state(false);
	let visibleOrderRows = $state.raw<readonly Row[]>([]);
	const visibleProductIds = $derived.by((): readonly Id<'products'>[] => {
		const ids = new Set<Id<'products'>>();
		for (const row of visibleOrderRows) {
			for (const line of inlineLinesOf(row)) {
				if (isProductId(line.product)) ids.add(line.product);
			}
		}
		return [...ids].toSorted();
	});
	// Live per-warehouse stock projection on Sales: scoped to the visible page's SKUs unless filtering all At-risk orders.
	const salesStockRead = $derived(
		direction === 'sales' && Boolean(ctx.catalog?.stock_snapshots)
			? onlyAtRisk
				? stockReadFor(ctx)
				: visibleProductIds.length > 0
					? stockReadFor(ctx, visibleProductIds)
					: null
			: null
	);
	// Hoisted single-batch pricing floor, warehouse group, unlinked PO, and missing-shipped delivery reads
	// (eliminates 50-75 N+1 per-row queries inside OrderLinesSubtable).
	const visibleWarehouseIds = $derived.by((): readonly Id<'warehouses'>[] => {
		const ids = new Set<Id<'warehouses'>>();
		for (const row of visibleOrderRows) {
			if (isWarehouseId(row['warehouse'])) ids.add(row['warehouse']);
		}
		return [...ids].toSorted();
	});
	const showFloors = $derived(
		direction === 'sales' && commercial && Boolean(ctx.catalog?.pricing_floors)
	);
	const pageFloors = batchOrderFloors(ctx, () => ({
		enabled: showFloors,
		products: visibleProductIds,
		warehouses: visibleWarehouseIds,
		knownWarehouses: salesStockRead?.current?.answer.warehouses.rows,
		readWarehouses: !ctx.catalog?.stock_snapshots && Boolean(ctx.catalog?.warehouses)
	}));
	const warehouseGroupById = $derived(pageFloors.warehouseGroupById);
	const floorBook = $derived(pageFloors.book);
	const unlinkedPoNumbers = $derived.by((): readonly string[] => {
		if (direction !== 'sales') return [];
		const missing = new Set<string>();
		for (const row of visibleOrderRows) {
			for (const line of inlineLinesOf(row)) {
				const info = resolvePurchaseLinkInfo(line);
				if (info.links.length > 1) {
					for (const link of info.links) {
						if (!link.poId && link.poNumber) missing.add(link.poNumber);
					}
				} else if (!info.poId && info.poNumber) {
					missing.add(info.poNumber);
				}
			}
		}
		return [...missing].toSorted();
	});
	const unlinkedPurchasesRead = $derived(
		direction === 'sales' ? purchaseOrdersNamed(ctx, unlinkedPoNumbers) : null
	);
	const missingShippedOrderIds = $derived.by((): readonly Id<'orders'>[] => {
		if (!commercial || !ctx.catalog?.transactions) return [];
		const ids: Id<'orders'>[] = [];
		for (const row of visibleOrderRows) {
			if (!row['linked'] || !isOrderId(row['id'])) continue;
			if (inlineLinesOf(row).some((line) => line.shipped_quantity == null)) ids.push(row['id']);
		}
		return ids;
	});
	const fallbackDeliveriesRead = $derived(
		missingShippedOrderIds.length > 0
			? ctx.query.transactions({
					name: 'row',
					omit: ['source', 'erp_id', 'employee', 'due_on', 'total'],
					where: {
						order: { in: missingShippedOrderIds },
						kind: { eq: 'delivery' },
						status: { eq: 'issued' }
					},
					limit: 500
				})
			: null
	);
	const deliveredByOrder = $derived.by(() => {
		const rows = fallbackDeliveriesRead?.current?.rows;
		if (!rows || rows.length === 0) return null;
		const grouped = Map.groupBy(rows, (tx) => tx.order);
		const map = new Map<Id<'orders'>, ReturnType<typeof deliveredByLine>>();
		for (const [oid, txs] of grouped) {
			if (oid) map.set(oid, deliveredByLine(txs));
		}
		return map;
	});
	const salesProjected = $derived(
		salesStockRead?.current
			? stockProjection(salesStockRead.current.answer, {
					today: day.today,
					others: salesStockRead.current.others.rows
				})
			: null
	);
	const shortagesByOrder = $derived<ReadonlyMap<Id<'orders'>, OrderShortageSummary>>(
		salesProjected ? orderShortages(salesProjected.products) : new Map()
	);
	const deliveryByLine = $derived.by(() => {
		const map = new Map<
			Id<'order_lines'>,
			{ readonly delivery: Delivery; readonly unit: string | null }
		>();
		if (!salesProjected) return map;
		for (const product of salesProjected.products) {
			for (const delivery of product.projection.deliveries) {
				if (delivery.line.kind === 'order' && delivery.line.line !== null) {
					map.set(delivery.line.line, { delivery, unit: product.parts.unit });
				}
			}
		}
		return map;
	});
	const atRiskOrderIds = $derived.by(() => {
		const ids = new Set<Id<'orders'>>(shortagesByOrder.keys());
		if (salesProjected) {
			for (const product of salesProjected.products) {
				for (const { why, line } of product.projection.uncounted) {
					if (
						why === 'passed' &&
						line.kind === 'order' &&
						line.direction === 'sales' &&
						line.orderId !== null
					) {
						ids.add(line.orderId);
					}
				}
			}
		}
		return [...ids];
	});
	const shortBadgeText = (summary: OrderShortageSummary) =>
		summary.singleUnit !== null && summary.totalShort !== null
			? ctx.t('orders.list.short_badge', {
					by: `−${shownText(ctx, summary.totalShort, summary.singleUnit) ?? ''} ${shownUnit(ctx, summary.singleUnit)}`
				})
			: ctx.t('orders.list.short_multi', { count: summary.lines.length });
	const shortTooltipText = (summary: OrderShortageSummary) =>
		summary.lines
			.map((line) => {
				const u = shownUnit(ctx, line.unit);
				const by = shownText(ctx, line.by, line.unit) ?? '';
				const left = shownText(ctx, line.left, line.unit);
				const bal =
					left !== null ? ` (${ctx.t('orders.fulfillment.balance', { left, unit: u })})` : '';
				return `${line.product} · ${line.day} · −${by} ${u}${bal}`;
			})
			.join('\n');
	// what the listed orders add up to, under their list, for whoever reads orders with their prices; what is archived
	// or void was never a sale or a purchase, so it adds up to nothing
	const totalled = $derived(
		scope !== 'archived' &&
			commercial &&
			ctx.catalog?.order_lines !== undefined &&
			ctx.catalog.order_lines.query === undefined
	);
	const totalsRead = $derived(totalled ? orderTotalsReads(ctx, direction, range, scope) : null);
	const totals = $derived(
		totalsRead?.orders.current && totalsRead.lines.current
			? orderTotals(totalsRead.orders.current, totalsRead.lines.current, ctx.locale)
			: null
	);
	const canSync = $derived(
		Boolean(ctx.catalog?.orders?.update && ctx.catalog?.orders?.fields?.total)
	);
	// the document preview loads when one is first opened
	const documentDialog = () => import('./order-document-dialog.svelte');
	let preview = $state<{
		readonly orders: readonly Id<'orders'>[];
		readonly mode: OrderPreviewMode;
	} | null>(null);
	const previewAction = (icon: string, name: string, mode: OrderPreviewMode) => ({
		icon,
		name,
		requires_selection: true as const,
		run: (ids: readonly Id<'orders'>[]) => {
			if (ids.length > 0) preview = { orders: [...ids], mode };
		}
	});
	class NoDrafts extends Schema.TaggedError<NoDrafts>()('NoDrafts', { message: Schema.String }) {}
	type Unlinked = { readonly id: Id<'orders'>; readonly number: string; readonly reason: string };
	let unlinked = $state.raw<{
		readonly total: number;
		readonly orders: readonly Unlinked[];
	} | null>(null);
	// the drafts in the selection go to Kingdee in one act; the ones that cannot are listed with why
	const linkSelected = (ids: readonly Id<'orders'>[]) =>
		Effect.gen(function* () {
			const { drafts, sys_integration } = yield* Effect.all(
				{
					drafts: ctx.query.orders({
						name: 'terms',
						where: { id: { in: [...ids] }, linked: { eq: false }, archived: { eq: false } },
						limit: ids.length
					}),
					sys_integration: ctx.query.sys_integration(ledgersRead)
				},
				{ concurrency: 'unbounded' }
			);
			if (drafts.rows.length === 0)
				return yield* new NoDrafts({ message: ctx.t('component.sync_no_drafts_selected') });
			// A connected ledger elsewhere never authorizes a local-only confirmation here.
			const blocked: Unlinked[] = [];
			const ready = drafts.rows.filter((draft) => {
				const { ledger, payment_terms } = draft;
				const setup = orderSetup(
					sys_integration.rows.find((row) => row.id === ledger?.id)?.configuration
				);
				const mapping = orderMapping(
					setup,
					draft.direction,
					draft.currency,
					payment_terms?.active ? payment_terms.code : ''
				);
				const managerOtherSo =
					draft.direction === 'sales' &&
					actor !== null &&
					!actor.admin &&
					ctx.policies.includes('manager') &&
					draft.owner !== actor.id;
				const reason = managerOtherSo
					? ctx.t('errors.manager_own_so_only')
					: draft.$approval
						? ctx.t('component.sync_pending_approval')
						: (ledgerBlocked(ctx, ledger) ??
							(!payment_terms
								? ctx.t('errors.payment_terms')
								: mapping.kind === 'incomplete'
									? ctx.t(orderSetupMessage(mapping.field))
									: null));
				if (reason === null) return true;
				blocked.push({ id: draft.id, number: draft.number, reason });
				return false;
			});
			if (ready.length === 0) {
				unlinked = { total: drafts.rows.length, orders: blocked };
				return;
			}
			const outcome = yield* linkDrafts(ready, (some) =>
				ctx.update.orders(some.map((target) => ({ target, set: { linked: true } })))
			);
			if (blocked.length === 0 && outcome.unlinked.length === 0) return outcome.linked;
			unlinked = {
				total: drafts.rows.length,
				orders: [
					...blocked,
					...outcome.unlinked.map(({ draft, failure }) => ({
						id: draft.id,
						number: draft.number,
						reason:
							failure._tag === 'ActRefused' &&
							failure.key !== undefined &&
							isMessageKey(failure.key)
								? ctx.t(failure.key, failure.values)
								: failure.message
					}))
				]
			};
		});
</script>

{#snippet orderStatusCell({ row }: { field: string; row: Row })}
	{@const orderId = isOrderId(row['id']) ? row['id'] : null}
	{@const short = row['active'] === true && orderId ? shortagesByOrder.get(orderId) : undefined}
	<Inline align="center" gap="xs" class="flex-wrap">
		<OrderStatusBadge {ctx} {row} />
		{#if isLateOrder(row, day.today)}
			<Badge variant="destructive">{ctx.t('orders.groups.late')}</Badge>
		{/if}
		{#if short}
			<Tooltip
				text={shortTooltipText(short)}
				side="bottom"
				content_class="max-w-80 whitespace-pre-line"
			>
				{#snippet trigger({ props })}
					<Badge {...props} tabindex={0} variant="destructive" class="cursor-help tabular-nums">
						{shortBadgeText(short)}
					</Badge>
				{/snippet}
			</Tooltip>
		{/if}
	</Inline>
{/snippet}
{#snippet poNumberCell({ row }: { row: Row })}
	{@const summary = poSummaryOf(row)}
	{#if summary.poNumbers.length === 0}
		<span class="text-muted-foreground">—</span>
	{:else}
		{@const primary = summary.poNumbers[0] ?? ''}
		{@const extra = summary.poNumbers.length - 1}
		<span class="inline-flex items-center gap-1 font-mono text-xs tabular-nums">
			{#if summary.firstPoId}
				<button
					type="button"
					class="underline decoration-dotted underline-offset-2 hover:text-brand"
					onclick={(e) => {
						e.stopPropagation();
						if (summary.firstPoId) open_record('orders', summary.firstPoId);
					}}
				>
					{primary}
				</button>
			{:else}
				<span>{primary}</span>
			{/if}
			{#if extra > 0}
				<Badge variant="outline">+{extra}</Badge>
			{/if}
		</span>
	{/if}
{/snippet}
{#snippet poUnitPriceCell({ row }: { row: Row })}
	{@const summary = poSummaryOf(row)}
	{#if summary.prices.length === 0}
		<span class="text-muted-foreground">—</span>
	{:else}
		{@const first = summary.prices[0]}
		{#if first}
			{@const shown = priceToDisplay(first.unitPrice, first.unit) ?? first.unitPrice}
			{@const scale = isKgUnit(first.unit) ? 2 : 4}
			{@const u = displayUnit(first.unit, ctx.locale) || first.unit || ''}
			<span class="tabular-nums text-xs">
				{first.currency ? `${first.currency} ` : ''}{format({ kind: 'decimal', scale }, shown, {
					locale: ctx.locale
				})}{u ? `/${u}` : ''}{#if summary.prices.length > 1}{' '}(+{summary.prices.length - 1}){/if}
			</span>
		{/if}
	{/if}
{/snippet}
{#snippet poDateCell({ row }: { row: Row })}
	{@const summary = poSummaryOf(row)}
	{#if summary.poDates.length === 0}
		<span class="text-muted-foreground">—</span>
	{:else}
		{@const first = summary.poDates[0]}
		{#if first}
			<span class="tabular-nums text-xs">
				{format({ kind: 'date' }, first, {
					locale: ctx.locale
				})}{#if summary.poDates.length > 1}{' '}(+{summary.poDates.length - 1}){/if}
			</span>
		{/if}
	{/if}
{/snippet}
{#snippet balanceCell({ row }: { row: Row })}
	{#if !row['linked'] || !row['active'] || !row['line_count']}
		<span class="text-muted-foreground">—</span>
	{:else if row['unreported_line_count']}
		<span class="text-meta">{ctx.t('component.order_balance_wait')}</span>
	{:else if row['open_line_count'] === 0}
		<span class="text-muted-foreground">{ctx.t('component.order_balance_complete')}</span>
	{:else}
		<span class="tabular-nums">{String(row['open_line_count'])} / {String(row['line_count'])}</span>
	{/if}
{/snippet}
{#snippet scopeShow()}
	<Combobox
		id="orders-scope"
		aria-label={ctx.t('component.scope_show')}
		class="w-auto"
		searchable={false}
		value={scope}
		options={orderScopes.map((value) => ({
			value,
			label: ctx.t(`component.order_scope.${value}`)
		}))}
		on_change={(next) => {
			scope = orderScopes.find((name) => name === next) ?? scope;
		}}
	/>
{/snippet}
{#snippet scopePeriod()}
	<PeriodPicker
		{ctx}
		id="orders-period"
		label={label(ctx, 'orders', 'ordered_on')}
		period={period.current}
		paginate={false}
		on_change={(next) => (period.current = next)}
	/>
{/snippet}
{#snippet scopeAtRisk()}
	<Button
		type="button"
		variant={onlyAtRisk ? 'destructive' : 'outline'}
		onclick={() => (onlyAtRisk = !onlyAtRisk)}
	>
		{ctx.t('orders.list.at_risk_filter', { count: atRiskOrderIds.length })}
	</Button>
{/snippet}
{#snippet scopeBar()}
	<ReportScope
		label={ctx.t('reports.scope.filters')}
		items={[
			{
				key: 'show',
				label: ctx.t('component.scope_show'),
				active: scope !== 'active',
				snippet: scopeShow
			},
			{
				key: 'period',
				label: ctx.t('component.period'),
				active: period.current.step !== 'all',
				snippet: scopePeriod
			},
			...(direction === 'sales' && (atRiskOrderIds.length > 0 || onlyAtRisk)
				? [{ key: 'at_risk', active: onlyAtRisk, snippet: scopeAtRisk }]
				: [])
		]}
	/>
{/snippet}
{#snippet ordersSummary()}
	<OrderTotals
		{ctx}
		{direction}
		summary={totals}
		failed={Boolean(totalsRead?.orders.error || totalsRead?.lines.error)}
	/>
{/snippet}
{#snippet orderLinesDetail(row: Row)}
	{@const orderId = isOrderId(row['id']) ? row['id'] : null}
	{@const whId = isWarehouseId(row['warehouse']) ? row['warehouse'] : null}
	<OrderLinesSubtable
		{ctx}
		order={row}
		{direction}
		{commercial}
		today={day.today}
		floor_book={floorBook}
		warehouse_group_code={whId ? (warehouseGroupById?.get(whId) ?? null) : null}
		purchase_order_of={direction === 'sales'
			? (num) => purchaseOrderOf(unlinkedPurchasesRead, num)
			: undefined}
		delivered={orderId ? deliveredByOrder?.get(orderId) : undefined}
		delivery_of={direction === 'sales' && salesProjected
			? (lineId) => deliveryByLine.get(lineId) ?? null
			: undefined}
	/>
{/snippet}
<AppShell
	description={ctx.t(
		direction === 'purchasing' ? 'app.purchasing.description' : 'app.sales.description'
	)}
	icon={direction === 'purchasing' ? 'lucide:shopping-cart' : 'lucide:shopping-bag'}
	title={ctx.t(direction === 'purchasing' ? 'app.purchasing.title' : 'app.sales.title')}
>
	{#snippet actions()}
		<ConnectionBadge
			{ctx}
			of="kingdee"
			name={ctx.t('component.kingdee')}
			note={ctx.t('component.kingdee_snapshot')}
		/>
	{/snippet}
	<Table
		{ctx}
		of="orders"
		key={direction === 'sales' ? 'sales_orders' : 'purchase_orders'}
		landmark="orders"
		where={{
			...ordersIn[scope],
			direction: { eq: direction },
			...(direction === 'sales' && onlyAtRisk ? { id: { in: atRiskOrderIds } } : {}),
			...(range ? { ordered_on: { gte: range.from, lt: range.until } } : {})
		}}
		order_by={[{ ordered_on: 'desc' }, { number: 'desc' }]}
		include={orderInclude}
		on_rows={(rows) => {
			visibleOrderRows = rows;
		}}
		row_detail={orderLinesDetail}
		has_row_detail={(row) => inlineLinesOf(row).length > 0}
		collapsible_detail
		columns={[
			'number',
			'party',
			{
				field: ctx.catalog?.orders?.fields?.kingdee ? 'kingdee' : 'linked',
				label: ctx.t('component.order_status'),
				width: 210,
				cell: orderStatusCell
			},
			{ field: 'open_line_count', cell: balanceCell },
			...(ctx.catalog?.orders?.fields?.total ? (['total'] as const) : []),
			'owner',
			...(direction === 'sales' && showSalesPoColumns
				? [
						{
							field: 'lines' as const,
							label: ctx.t('models.order_lines.fields.purchase_order_no'),
							width: 150,
							hide: 'narrow' as const,
							cell: poNumberCell
						},
						{
							field: 'trade' as const,
							label: ctx.t('orders.po_link.unit_price'),
							width: 136,
							align: 'end' as const,
							hide: 'narrow' as const,
							cell: poUnitPriceCell
						},
						{
							field: 'unreported_line_count' as const,
							label: ctx.t('orders.po_link.date'),
							width: 112,
							hide: 'narrow' as const,
							cell: poDateCell
						}
					]
				: [])
		]}
		selection_matrix_aggregation={{
			...(ctx.catalog?.orders?.fields?.total
				? { total: sum_money(ctx.t('models.orders.fields.total')) }
				: {})
		}}
		toolbar={{
			title: ctx.t(
				direction === 'purchasing' ? 'component.purchase_orders' : 'component.sales_orders'
			),
			new: canCreate(direction)
				? () => open_record('orders', 'new', { values: { direction } })
				: false,
			trailing: scopeBar,
			actions: [
				...(canSync
					? [
							{
								icon: 'lucide:refresh-cw',
								landmark: 'link',
								name: ctx.t('component.sync_kingdee'),
								description: ctx.t('component.sync_kingdee_bulk_hint'),
								requires_selection: true as const,
								disabled: () => kingdeeBlocked,
								run: linkSelected
							}
						]
					: []),
				...(ctx.catalog?.document_templates && ctx.catalog?.orders?.fields?.total
					? [
							...(direction === 'sales'
								? [
										previewAction(
											'lucide:file-text',
											ctx.t('component.preview_quotations'),
											'quotation'
										)
									]
								: []),
							previewAction('lucide:file-down', ctx.t('component.preview_contracts'), 'contract')
						]
					: [])
			]
		}}
		summary={totalled ? ordersSummary : undefined}
	>
		{#snippet empty()}
			<EmptyState title={ctx.t(`component.order_scope_empty.${scope}`)}>
				{#if scope !== 'all'}
					<Button variant="outline" onclick={() => (scope = 'all')}>
						{ctx.t('component.order_scope_show_all')}
					</Button>
				{/if}
			</EmptyState>
		{/snippet}
	</Table>
</AppShell>
{#if preview}
	{@const opened = preview}
	{#await documentDialog() then { default: OrderDocumentDialog }}
		<OrderDocumentDialog
			{ctx}
			orders={opened.orders}
			mode={opened.mode}
			on_close={() => (preview = null)}
		/>
	{:catch failure}
		<OverlayFailure
			{ctx}
			title={ctx.t(
				opened.mode === 'quotation' ? 'component.preview_quotation' : 'component.preview_contract'
			)}
			{failure}
			on_close={() => (preview = null)}
		/>
	{/await}
{/if}
{#if unlinked}
	<Dialog.Root
		open
		on_open_change={(open) => {
			if (!open) unlinked = null;
		}}
	>
		<Dialog.Content class="max-w-2xl">
			<Dialog.Title>
				{ctx.t('component.orders_not_linked', {
					count: unlinked.orders.length,
					total: unlinked.total
				})}
			</Dialog.Title>
			<Dialog.Description>{ctx.t('component.not_linked_hint')}</Dialog.Description>
			<Table
				{ctx}
				of={unlinked.orders}
				embedded
				columns={[
					{ field: 'number', label: ctx.t('models.orders.fields.number') },
					{ field: 'reason', label: ctx.t('component.not_linked_reason') }
				]}
				on_open={(order) => {
					unlinked = null;
					open_record('orders', order.id);
				}}
			/>
		</Dialog.Content>
	</Dialog.Root>
{/if}
