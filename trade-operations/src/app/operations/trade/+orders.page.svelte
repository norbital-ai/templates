<script lang="ts">
	import type { PageContext } from '@norbital-ai/fuselage/page';
	let { ctx }: { ctx: PageContext } = $props();
	import { Effect, Schema } from 'effect';
	import { SvelteMap } from 'svelte/reactivity';
	import { Dialog, open_record, sum_money, Table, Tabs, type Row } from '@norbital-ai/ui';
	import { AppShell } from '@norbital-ai/ui/layout';
	import { id_of, type Id } from '@norbital-ai/fuselage';
	import { deliveredByLine } from '../../../data/model/orders/order-delivery.js';
	import {
		kingdeeIntegrationRead,
		kingdeeConnectionStatus,
		kingdeeStatusDetail,
		workspaceKingdeeSummary
	} from '../../../integration/kingdee/connection-status.js';
	import KingdeeStatusBadge from '../../../lib/ui/kingdee-status-badge.svelte';
	import OrderStatusBadge from '../../../lib/ui/order-status-badge.svelte';
	import type { OrderPreviewMode } from '../../../lib/order-document/order-document.js';
	import { isMessageKey } from '../../../lib/message-key.js';
	import {
		orderSetup,
		orderMapping,
		orderSetupMessage
	} from '../../../integration/kingdee/configuration.js';
	import { linkDrafts } from './link-orders.js';
	import OrderDocumentDialog from './order-document-dialog.svelte';
	import OrderLinesSubtable, { type PreviewLine } from './order-lines-subtable.svelte';

	const actor = $derived(ctx.actor?.kind === 'member' ? ctx.actor : null);
	const canCreate = (direction: 'sales' | 'purchasing') =>
		ctx.catalog?.orders?.create &&
		(actor?.admin ||
			ctx.policies.includes('manager') ||
			ctx.policies.includes(direction === 'sales' ? 'sales' : 'procurement'));
	function newOrder(direction: 'sales' | 'purchasing') {
		open_record('orders', 'new', { values: { direction } });
	}
	const purchaseOnly = $derived(
		Boolean(
			actor &&
			!actor.admin &&
			ctx.policies.includes('procurement') &&
			!ctx.policies.some((policy) => ['sales', 'manager', 'finance', 'logistics'].includes(policy))
		)
	);
	const showPurchase = $derived(
		Boolean(
			actor?.admin ||
			ctx.policies.some((policy) =>
				['procurement', 'manager', 'finance', 'logistics'].includes(policy)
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
	const isOrderId = Schema.is(id_of('orders'));
	const isWarehouseId = Schema.is(id_of('warehouses'));
	const commercial = $derived(ctx.catalog?.orders?.output === undefined);
	const logisticsLines = $derived(ctx.catalog?.order_lines?.output === 'logistics');
	const mountedOrders = new SvelteMap<Id<'orders'>, Row>();
	function registerOrder(id: Id<'orders'>, row: Row) {
		mountedOrders.set(id, row);
		return () => {
			if (mountedOrders.get(id) === row) mountedOrders.delete(id);
		};
	}
	const mountedOrderIds = $derived([...mountedOrders.keys()].sort());
	const mountedWarehouseIds = $derived(
		[
			...new Set(
				[...mountedOrders.values()].flatMap((row) =>
					isWarehouseId(row['warehouse']) ? [row['warehouse']] : []
				)
			)
		].sort()
	);
	const mountedLinesRead = $derived(
		mountedOrderIds.length > 0
			? ctx.query({
					order_lines: logisticsLines
						? {
								output: 'logistics' as const,
								where: { order: { in: mountedOrderIds } },
								fields: [
									'order',
									'product',
									'quantity',
									'unit',
									'shipped_quantity',
									'line_closed',
									'packaging'
								],
								order_by: [{ created_at: 'asc' }, { id: 'asc' }],
								limit: 500
							}
						: {
								where: { order: { in: mountedOrderIds } },
								fields: [
									'order',
									'product',
									'quantity',
									'unit',
									'shipped_quantity',
									'line_closed',
									'unit_price',
									'discount_pct',
									'tax_rate',
									'total',
									'currency',
									'packaging',
									'purchase_order_no'
								],
								order_by: [{ created_at: 'asc' }, { id: 'asc' }],
								limit: 500
							},
					...(commercial && mountedWarehouseIds.length > 0
						? {
								warehouses: {
									where: { id: { in: mountedWarehouseIds } },
									fields: ['group_code'],
									limit: mountedWarehouseIds.length
								}
							}
						: {})
				})
			: null
	);
	const allMountedLines = $derived<readonly PreviewLine[]>(
		mountedLinesRead?.current?.order_lines.rows ?? []
	);
	const linesByOrder = $derived.by(() => {
		const map = new Map<Id<'orders'>, PreviewLine[]>();
		for (const line of allMountedLines) {
			const bucket = map.get(line.order);
			if (bucket) bucket.push(line);
			else map.set(line.order, [line]);
		}
		return map;
	});
	const warehouseGroupById = $derived(
		new Map(
			(mountedLinesRead?.current?.warehouses?.rows ?? []).map((row) => [
				row.id,
				row.group_code ?? null
			])
		)
	);
	const mountedPackagingIds = $derived(
		[...new Set(allMountedLines.flatMap((line) => (line.packaging ? [line.packaging] : [])))].sort()
	);
	const salesProductIds = $derived(
		commercial && ctx.catalog?.pricing_floors
			? [
					...new Set(
						allMountedLines.flatMap((line) =>
							mountedOrders.get(line.order)?.['direction'] === 'sales' ? [line.product] : []
						)
					)
				].sort()
			: []
	);
	const salesGroupCodes = $derived(
		commercial && ctx.catalog?.pricing_floors
			? [
					...new Set(
						[...mountedOrders.values()].flatMap((row) => {
							if (row['direction'] !== 'sales') return [];
							const wh = isWarehouseId(row['warehouse']) ? row['warehouse'] : null;
							const code = wh ? warehouseGroupById.get(wh) : null;
							return code ? [code] : [];
						})
					)
				].sort()
			: []
	);
	const fallbackDeliveryOrderIds = $derived(
		commercial && ctx.catalog?.transactions
			? [
					...new Set(
						allMountedLines.flatMap((line) => {
							const order = mountedOrders.get(line.order);
							return order?.['linked'] && line.shipped_quantity == null ? [line.order] : [];
						})
					)
				].sort()
			: []
	);
	const mountedPackagingsRead = $derived(
		mountedPackagingIds.length > 0 && ctx.catalog?.packagings
			? ctx.query({
					packagings: {
						where: { id: { in: mountedPackagingIds } },
						fields: ['name'],
						limit: mountedPackagingIds.length
					}
				})
			: null
	);
	const mountedFloorsRead = $derived(
		salesProductIds.length > 0 && salesGroupCodes.length > 0
			? ctx.query({
					pricing_floors: {
						where: {
							product: { in: salesProductIds },
							group_code: { in: salesGroupCodes }
						},
						fields: ['product', 'group_code', 'currency', 'unit', 'effective_on', 'floor_net'],
						order_by: [{ effective_on: 'desc' }, { id: 'desc' }],
						limit: 1000
					}
				})
			: null
	);
	const mountedDeliveriesRead = $derived(
		fallbackDeliveryOrderIds.length > 0
			? ctx.query({
					transactions: {
						where: {
							order: { in: fallbackDeliveryOrderIds },
							kind: { eq: 'delivery' },
							status: { eq: 'issued' }
						},
						fields: ['items', 'source_updated_at'],
						limit: 200
					}
				})
			: null
	);
	const packagingsById = $derived(
		new Map(
			(mountedPackagingsRead?.current?.packagings.rows ?? []).map((row) => [row.id, row.name])
		)
	);
	const mountedFloors = $derived(mountedFloorsRead?.current?.pricing_floors.rows ?? []);
	const mountedDelivered = $derived(
		deliveredByLine(mountedDeliveriesRead?.current?.transactions.rows ?? [])
	);
	const canSync = $derived(
		Boolean(ctx.catalog?.orders?.update && ctx.catalog?.orders?.fields?.total)
	);
	let preview = $state<{ readonly order: Id<'orders'>; readonly mode: OrderPreviewMode } | null>(
		null
	);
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
					fields: ['revision', 'number', 'direction', 'currency', 'ledger', 'payment_terms'],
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
				const reason = draft.$approval
					? ctx.t('component.sync_pending_approval')
					: !ledger
						? ctx.t('component.kingdee_not_configured_sync')
						: state === 'off'
							? ctx.t('component.kingdee_off_sync')
							: state === 'connection_error'
								? (kingdeeStatusDetail(ledger) ?? ctx.t('component.kingdee_connection_error_sync'))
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
	<OrderStatusBadge {ctx} {row} />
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
{#snippet orders(direction: 'sales' | 'purchasing')}
	{#snippet orderLinesDetail(row: Row)}
		{@const orderId = isOrderId(row['id']) ? row['id'] : null}
		{@const whId = isWarehouseId(row['warehouse']) ? row['warehouse'] : null}
		<OrderLinesSubtable
			{ctx}
			order={row}
			{direction}
			{commercial}
			loading={mountedLinesRead?.current === undefined}
			lines={orderId ? (linesByOrder.get(orderId) ?? []) : []}
			groupCode={whId ? (warehouseGroupById.get(whId) ?? null) : null}
			floors={mountedFloors}
			delivered={mountedDelivered}
			packagings={packagingsById}
			on_mount={registerOrder}
		/>
	{/snippet}
	<Table
		{ctx}
		of="orders"
		landmark="orders"
		where={{ direction: { eq: direction } }}
		initial_filter={{ active: { eq: true } }}
		order_by={[{ ordered_on: 'desc' }, { number: 'desc' }]}
		row_detail={orderLinesDetail}
		has_row_detail={(row) => Number(row['line_count'] ?? 0) > 0}
		columns={[
			'number',
			'party',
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
			new: canCreate(direction) ? () => newOrder(direction) : false,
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
										{
											icon: 'lucide:file-text',
											name: ctx.t('component.preview_quotation'),
											requires_selection: true as const,
											disabled: (ids: readonly Id<'orders'>[]) =>
												ids.length === 1 ? null : ctx.t('component.select_one_order'),
											run: (ids: readonly Id<'orders'>[]) => {
												const id = ids[0];
												if (id) preview = { order: id, mode: 'quotation' };
											}
										}
									]
								: []),
							{
								icon: 'lucide:eye',
								name: ctx.t('component.preview_contract'),
								requires_selection: true as const,
								disabled: (ids: readonly Id<'orders'>[]) =>
									ids.length === 1 ? null : ctx.t('component.select_one_order'),
								run: (ids: readonly Id<'orders'>[]) => {
									const id = ids[0];
									if (id) preview = { order: id, mode: 'contract' };
								}
							}
						]
					: [])
			]
		}}
	/>
{/snippet}
{#snippet sales()}{@render orders('sales')}{/snippet}
{#snippet purchases()}{@render orders('purchasing')}{/snippet}
<AppShell
	description={ctx.t('app.trade.description')}
	icon="lucide:clipboard-list"
	title={ctx.t('component.orders')}
	variant={showPurchase ? 'full' : 'page'}
>
	{#snippet actions()}
		<KingdeeStatusBadge {ctx} read={kingdeeRead} orders />
	{/snippet}
	{#if showPurchase}
		<Tabs
			tabs={[
				...(purchaseOnly
					? []
					: [{ name: 'sales', title: ctx.t('component.sales_orders'), body: sales }]),
				{ name: 'purchasing', title: ctx.t('component.purchase_orders'), body: purchases }
			]}
		/>
	{:else}{@render sales()}{/if}
</AppShell>
{#if preview}
	<OrderDocumentDialog
		{ctx}
		order={preview.order}
		mode={preview.mode}
		on_close={() => (preview = null)}
	/>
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
