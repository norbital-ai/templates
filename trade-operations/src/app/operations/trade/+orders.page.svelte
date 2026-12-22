<script lang="ts">
	import type { PageContext } from '@norbital-ai/fuselage/page';
	let { ctx }: { ctx: PageContext } = $props();
	import { Effect, Schema } from 'effect';
	import {
		Badge,
		Button,
		Combobox,
		Dialog,
		EmptyState,
		format,
		InputGroup,
		label,
		open_record,
		sum_money,
		Table,
		Tabs,
		type Row
	} from '@norbital-ai/ui';
	import { PersistedState, watch } from '@norbital-ai/ui/behaviors';
	import { AppShell, Inline, Stack } from '@norbital-ai/ui/layout';
	import type { Id } from '@norbital-ai/fuselage';
	import {
		kingdeeIntegrationRead,
		kingdeeConnectionStatus,
		kingdeeStatusDetail,
		workspaceKingdeeSummary
	} from '../../../integration/kingdee/connection-status.js';
	import KingdeeStatusBadge from '../../../lib/ui/kingdee-status-badge.svelte';
	import OrderStatusBadge from '../../../lib/ui/order-status-badge.svelte';
	import OverlayFailure from '../../../lib/ui/overlay-failure.svelte';
	import type { OrderPreviewMode } from '../../../lib/order-document/order-document.js';
	import { isMessageKey } from '../../../lib/message-key.js';
	import {
		orderSetup,
		orderMapping,
		orderSetupMessage
	} from '../../../integration/kingdee/configuration.js';
	import type { FloorBook } from '../../../lib/commercial.js';
	import { linkDrafts } from './link-orders.js';
	import { Period, periodRange } from '../../../lib/period.js';
	import { orderTotals, orderTotalsRead } from '../../../lib/order-totals.js';
	import { displayUnit, qtyToDisplay } from '../../../lib/unit-display.js';
	import DeliveryPlan from './delivery-plan.svelte';
	import { orderScopes, ordersIn, type OrderScope } from '../../../lib/order-scope.js';
	import PeriodPicker from '../../../lib/ui/period-picker.svelte';
	import ReportScope from '../../../lib/ui/report-scope.svelte';
	import OrderTotals from '../../../lib/ui/order-totals.svelte';
	import OrderLinesSubtable, {
		inlineGroupCodeOf,
		inlineLinesOf,
		isLateOrder
	} from './order-lines-subtable.svelte';

	const actor = $derived(ctx.actor?.kind === 'member' ? ctx.actor : null);
	const canCreate = (direction: 'sales' | 'purchasing') =>
		ctx.catalog?.orders?.create &&
		(actor?.admin ||
			ctx.policies.includes('manager') ||
			ctx.policies.includes(direction === 'sales' ? 'sales' : 'procurement'));
	const purchaseOnly = $derived(
		Boolean(
			actor &&
			!actor.admin &&
			ctx.policies.includes('procurement') &&
			!ctx.policies.some((policy) =>
				['all_orders', 'sales', 'manager', 'finance', 'logistics'].includes(policy)
			)
		)
	);
	const showPurchase = $derived(
		Boolean(
			actor?.admin ||
			ctx.policies.some((policy) =>
				['all_orders', 'procurement', 'manager', 'finance', 'logistics'].includes(policy)
			)
		)
	);
	const kingdeeRead = $derived(
		ctx.catalog?.sys_integration ? ctx.query(kingdeeIntegrationRead) : null
	);
	const kingdeeInstances = $derived(kingdeeRead?.current?.sys_integration.rows ?? null);
	const kingdeeSummary = $derived(
		kingdeeInstances === null ? null : workspaceKingdeeSummary(kingdeeInstances)
	);
	const kingdeeBlocked = $derived(
		kingdeeSummary?.state === 'not_configured'
			? ctx.t('component.kingdee_not_configured_sync')
			: kingdeeSummary?.state === 'off'
				? ctx.t('component.kingdee_off_sync')
				: kingdeeSummary?.state === 'connection_error'
					? (kingdeeSummary.detail ?? ctx.t('component.kingdee_connection_error_sync'))
					: null
	);
	const commercial = $derived(ctx.catalog?.orders?.output === undefined);
	const lineFields = [
		'id',
		'product',
		'product_name',
		'product_spec',
		'quantity',
		'unit',
		'shipped_quantity',
		'line_closed'
	];
	const orderInclude = $derived({
		...(commercial ? { warehouse: { fields: ['name', 'group_code'] } } : {}),
		lines: {
			fields: commercial
				? [
						...lineFields,
						'unit_price',
						'discount_pct',
						'tax_rate',
						'total',
						'currency',
						'purchase_order_no'
					]
				: lineFields,
			order_by: [{ created_at: 'asc' }, { id: 'asc' }],
			limit: 200
		},
		'lines.packaging': { fields: ['name'] },
		'lines.group': { fields: ['estimated_delivery_date'] },
		...(commercial
			? {
					transactions: {
						where: { kind: { eq: 'delivery' }, status: { eq: 'issued' } },
						fields: ['items'],
						limit: 50
					}
				}
			: {})
	});
	// a notice about a delivery opens the page on the plan
	const linkedTab =
		typeof location === 'undefined' ? null : new URL(location.href).searchParams.get('tab');
	let tab = $state(linkedTab === 'plan' ? 'plan' : purchaseOnly ? 'purchasing' : 'sales');
	// one period for both sides, by the date each order was signed, kept with the viewer: every order until one is picked
	const day = ctx.clock('day');
	const period = new PersistedState<Period>(
		'trade:orders-period',
		{ step: 'all', on: null },
		{ schema: Period }
	);
	const range = $derived(periodRange(period.current, day.today));
	// what is still open, each time the page opens
	let scope = $state<OrderScope>('active');
	// what the listed orders add up to, under their list, for whoever reads orders with their prices; what is archived
	// or void was never a sale or a purchase, so it adds up to nothing
	const totalled = $derived(
		scope !== 'archived' &&
			commercial &&
			ctx.catalog?.order_lines !== undefined &&
			ctx.catalog.order_lines.output === undefined
	);
	const totalsRead = $derived(
		totalled && (tab === 'sales' || tab === 'purchasing')
			? ctx.query(orderTotalsRead(tab, range, scope))
			: null
	);
	const totals = $derived(totalsRead?.current ? orderTotals(totalsRead.current, ctx.locale) : null);
	let salesPageRows = $state.raw<readonly Row[]>([]);
	const salesProductIds = $derived(
		commercial && ctx.catalog?.pricing_floors
			? [
					...new Set(salesPageRows.flatMap((row) => inlineLinesOf(row).map((line) => line.product)))
				].sort()
			: []
	);
	const salesGroupCodes = $derived(
		commercial && ctx.catalog?.pricing_floors
			? [
					...new Set(
						salesPageRows.flatMap((row) => {
							const code = inlineGroupCodeOf(row);
							return code ? [code] : [];
						})
					)
				].sort()
			: []
	);
	const pageFloorsRead = $derived(
		salesProductIds.length > 0 && salesGroupCodes.length > 0
			? ctx.query({
					pricing_floors: {
						where: {
							product: { in: salesProductIds },
							group_code: { in: salesGroupCodes }
						},
						fields: ['product', 'group_code', 'currency', 'unit', 'effective_on', 'floor_net'],
						order_by: [{ effective_on: 'desc' }, { id: 'desc' }],
						// fuselage-check:allow page-read-limit -- every floor of the page's products in their regions: the one in force on each order's date comes from all of them
						limit: 1000
					}
				})
			: null
	);
	const answeredFloors = $derived.by((): FloorBook | null => {
		const floors = pageFloorsRead?.current?.pricing_floors.rows;
		return floors ? { groups: salesGroupCodes, products: salesProductIds, floors } : null;
	});
	let settledFloors = $state.raw<FloorBook | null>(null);
	watch(
		() => answeredFloors,
		(next) => {
			if (next !== null) settledFloors = next;
		}
	);
	const pageFloors = $derived(answeredFloors ?? settledFloors);
	const canSync = $derived(
		Boolean(ctx.catalog?.orders?.update && ctx.catalog?.orders?.fields?.total)
	);
	// the document preview loads when one is first opened
	const documentDialog = () => import('./order-document-dialog.svelte');
	let preview = $state<{ readonly order: Id<'orders'>; readonly mode: OrderPreviewMode } | null>(
		null
	);
	const previewAction = (icon: string, name: string, mode: OrderPreviewMode) => ({
		icon,
		name,
		requires_selection: true as const,
		disabled: (ids: readonly Id<'orders'>[]) =>
			ids.length === 1 ? null : ctx.t('component.select_one_order'),
		run: (ids: readonly Id<'orders'>[]) => {
			const id = ids[0];
			if (id) preview = { order: id, mode };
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
			const { orders: drafts, sys_integration } = yield* ctx.query({
				...kingdeeIntegrationRead,
				orders: {
					where: { id: { in: [...ids] }, linked: { eq: false }, archived: { eq: false } },
					fields: [
						'revision',
						'number',
						'direction',
						'owner',
						'currency',
						'ledger',
						'payment_terms'
					],
					ledger: { fields: ['active', 'status'] },
					payment_terms: { fields: ['code', 'active'] },
					limit: ids.length
				}
			});
			if (drafts.rows.length === 0)
				return yield* new NoDrafts({ message: ctx.t('component.sync_no_drafts_selected') });
			// A connected ledger elsewhere never authorizes a local-only confirmation here.
			const setups = new Map(
				sys_integration.rows.map((row) => [row.id, orderSetup(row.configuration)])
			);
			const blocked: Unlinked[] = [];
			const ready = drafts.rows.filter((draft) => {
				const { ledger, payment_terms } = draft;
				const setup = (ledger && setups.get(ledger.id)) ?? orderSetup(undefined);
				const mapping = orderMapping(
					setup,
					draft.direction,
					draft.currency,
					payment_terms?.active ? payment_terms.code : ''
				);
				const state = ledger && kingdeeConnectionStatus(ledger);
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
						: !ledger
							? ctx.t('component.kingdee_not_configured_sync')
							: state === 'off'
								? ctx.t('component.kingdee_off_sync')
								: state === 'connection_error'
									? (kingdeeStatusDetail(ledger) ??
										ctx.t('component.kingdee_connection_error_sync'))
									: !payment_terms
										? ctx.t('errors.payment_terms')
										: mapping.kind === 'incomplete'
											? ctx.t(orderSetupMessage(mapping.field))
											: null;
				if (reason === null) return true;
				blocked.push({ id: draft.id, number: draft.number, reason });
				return false;
			});
			if (ready.length === 0) {
				unlinked = { total: drafts.rows.length, orders: blocked };
				return;
			}
			const outcome = yield* linkDrafts(ready, (some) =>
				ctx.act({
					'orders.update': some.map((target) => ({ target, set: { linked: true } }))
				})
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
	<Inline align="center" gap="xs">
		<OrderStatusBadge {ctx} {row} />
		{#if isLateOrder(row, day.today)}
			<Badge variant="destructive">{ctx.t('orders.groups.late')}</Badge>
		{/if}
	</Inline>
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
{#snippet goodsCell({ row }: { row: Row })}
	{@const lines = inlineLinesOf(row)}
	{#if lines.length === 0}
		<span class="text-muted-foreground">—</span>
	{:else}
		<!-- each line's model beside its quantity; a long order shows its first lines, and its row opens the rest -->
		<div class="grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-0.5 py-1">
			{#each lines.slice(0, 3) as line (line.id)}
				{@const shown = qtyToDisplay(line.quantity, line.unit)}
				<span class="truncate" title={line.product_name || undefined}>
					{line.product_spec || line.product_name || '—'}
				</span>
				<span class="text-right whitespace-nowrap tabular-nums">
					{shown === null
						? '—'
						: format({ kind: 'decimal', scale: 3 }, shown, { locale: ctx.locale })}
					{displayUnit(line.unit, ctx.locale)}
				</span>
			{/each}
			{#if lines.length > 3}
				<span class="text-muted-foreground col-span-2">
					{ctx.t('component.order_more_lines', { count: lines.length - 3 })}
				</span>
			{/if}
		</div>
	{/if}
{/snippet}
{#snippet scopeBar()}
	<ReportScope label={ctx.t('reports.scope.filters')}>
		<InputGroup label={ctx.t('component.scope_show')} for="orders-scope">
			<Combobox
				id="orders-scope"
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
		</InputGroup>
		<PeriodPicker
			{ctx}
			id="orders-period"
			label={label(ctx, 'orders', 'ordered_on')}
			period={period.current}
			paginate={false}
			on_change={(next) => (period.current = next)}
		/>
	</ReportScope>
{/snippet}
{#snippet orders(direction: 'sales' | 'purchasing')}
	{#snippet orderLinesDetail(row: Row)}
		<OrderLinesSubtable {ctx} order={row} {direction} {commercial} floors={pageFloors} />
	{/snippet}
	<Table
		{ctx}
		of="orders"
		key={direction === 'sales' ? 'sales_orders' : 'purchase_orders'}
		landmark="orders"
		where={{
			...ordersIn[scope],
			direction: { eq: direction },
			...(range ? { ordered_on: { gte: range.from, lt: range.until } } : {})
		}}
		order_by={[{ ordered_on: 'desc' }, { number: 'desc' }]}
		include={orderInclude}
		{...direction === 'sales'
			? {
					on_rows: (rows: readonly Row[]) => {
						salesPageRows = rows;
					}
				}
			: {}}
		row_detail={orderLinesDetail}
		has_row_detail={(row) => inlineLinesOf(row).length > 0}
		collapsible_detail
		columns={[
			'number',
			'party',
			{ field: 'lines', label: ctx.t('component.order_goods'), cell: goodsCell },
			{
				field: ctx.catalog?.orders?.fields?.kingdee ? 'kingdee' : 'linked',
				label: ctx.t('component.order_status'),
				cell: orderStatusCell
			},
			{ field: 'open_line_count', cell: balanceCell },
			...(ctx.catalog?.orders?.fields?.total ? (['total'] as const) : []),
			'owner'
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
											ctx.t('component.preview_quotation'),
											'quotation'
										)
									]
								: []),
							previewAction('lucide:eye', ctx.t('component.preview_contract'), 'contract')
						]
					: [])
			]
		}}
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
{/snippet}
{#snippet withTotals(direction: 'sales' | 'purchasing')}
	{#if totalled}
		<Stack size="fill" min_height="18rem" gap="sm">
			<OrderTotals {ctx} {direction} summary={totals} failed={Boolean(totalsRead?.error)} />
			{@render orders(direction)}
		</Stack>
	{:else}{@render orders(direction)}{/if}
{/snippet}
{#snippet sales()}{@render withTotals('sales')}{/snippet}
{#snippet purchases()}{@render withTotals('purchasing')}{/snippet}
{#snippet plan()}<DeliveryPlan {ctx} />{/snippet}
<AppShell
	description={ctx.t('app.trade.description')}
	icon="lucide:clipboard-list"
	title={ctx.t('component.orders')}
	variant="full"
>
	{#snippet actions()}
		<KingdeeStatusBadge {ctx} read={kingdeeRead} orders />
	{/snippet}
	<Tabs
		value={tab}
		on_value_change={(next) => (tab = next)}
		tabs={[
			...(purchaseOnly
				? []
				: [{ name: 'sales', title: ctx.t('component.sales_orders'), body: sales }]),
			...(showPurchase
				? [{ name: 'purchasing', title: ctx.t('component.purchase_orders'), body: purchases }]
				: []),
			...(ctx.catalog?.stock_snapshots
				? [{ name: 'plan', title: ctx.t('plan.title'), body: plan }]
				: [])
		]}
	/>
</AppShell>
{#if preview}
	{@const opened = preview}
	{#await documentDialog() then { default: OrderDocumentDialog }}
		<OrderDocumentDialog
			{ctx}
			order={opened.order}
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
