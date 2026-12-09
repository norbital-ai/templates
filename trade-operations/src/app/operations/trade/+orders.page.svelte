<script lang="ts">
	import type { PageContext } from '@norbital-ai/fuselage/page';
	let { ctx }: { ctx: PageContext } = $props();
	import { Effect, Schema } from 'effect';
	import {
		Badge,
		download_blob,
		open_record,
		sum_money,
		Table,
		Tabs,
		type Row
	} from '@norbital-ai/ui';
	import { AppShell, Stack } from '@norbital-ai/ui/layout';
	import type { Id } from '@norbital-ai/fuselage';
	import { zip } from '../../../lib/xlsx.js';
	import KingdeeStatusBadge from '../../../lib/ui/kingdee-status-badge.svelte';
	import { documentRead } from '../../../lib/order-document/order-document.js';
	import OrderDocumentDialog from './order-document-dialog.svelte';
	import { orderPdf } from './order-pdf.js';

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
	const KingdeeMirror = Schema.Struct({
		status: Schema.Literals(['draft', 'issued', 'void']),
		closed: Schema.Boolean
	});
	const decodeKingdee = Schema.decodeUnknownOption(KingdeeMirror);
	let selectedOrder = $state<Id<'orders'> | null>(null);
	const day = ctx.clock('day');
	// one read for every selected order, then each one's PDF
	const downloadOrderPdfs = (orderIds: readonly Id<'orders'>[], name: string) =>
		Effect.gen(function* () {
			const answer = yield* ctx.query(documentRead(orderIds));
			const files = yield* Effect.forEach(orderIds, (order) => orderPdf(ctx, answer, order, true));
			download_blob(zip(files.map(({ document, bytes }) => ({ name: document.filename, bytes }))), {
				name,
				mime: 'application/zip'
			});
		});
</script>

{#snippet orderStatusCell({ row }: { field: string; row: Row })}
	{#if row['status'] === 'draft'}
		<Badge variant="outline">{ctx.t('models.orders.fields.status.draft')}</Badge>
	{:else}
		{@const mirror = decodeKingdee(row['kingdee'])}
		{#if mirror._tag === 'Some'}
			{@const so = mirror.value}
			{@const badge = so.closed
				? { label: ctx.t('component.kingdee_status_closed'), variant: 'outline' as const }
				: so.status === 'issued'
					? { label: ctx.t('component.confirmation_confirmed'), variant: 'success' as const }
					: so.status === 'void'
						? { label: ctx.t('component.kingdee_status_void'), variant: 'destructive' as const }
						: { label: ctx.t('component.contract_pending'), variant: 'warning' as const }}
			<Badge variant={badge.variant}>{badge.label}</Badge>
		{:else if ctx.catalog?.orders?.fields?.kingdee}
			<Badge variant="warning">{ctx.t('component.contract_pending')}</Badge>
		{:else}
			<Badge variant="success">{ctx.t('models.orders.fields.status.confirmed')}</Badge>
		{/if}
	{/if}
{/snippet}
{#snippet orders(direction: 'sales' | 'purchasing')}
	<Table
		{ctx}
		of="orders"
		where={{ direction: { eq: direction } }}
		initial_filter={{ active: { eq: true } }}
		columns={[
			'number',
			'title',
			'party',
			{
				field: 'status',
				label: ctx.t('component.order_status'),
				cell: orderStatusCell
			},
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
			actions:
				ctx.catalog?.document_templates && ctx.catalog?.orders?.fields?.total
					? [
							{
								icon: 'lucide:eye',
								name: ctx.t('component.preview_document'),
								requires_selection: true,
								disabled: (ids) => (ids.length === 1 ? null : ctx.t('component.select_one_order')),
								run: (ids) => {
									selectedOrder = ids[0] ?? null;
								}
							},
							{
								icon: 'lucide:file-down',
								name: ctx.t('component.download_pdfs'),
								requires_selection: true,
								run: (ids) => downloadOrderPdfs(ids, `${direction}-orders-${day.today}.zip`)
							}
						]
					: []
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
		<KingdeeStatusBadge {ctx} />
	{/snippet}
	<Stack size="fill" gap="sm">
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
	</Stack>
</AppShell>
{#if selectedOrder}
	<OrderDocumentDialog {ctx} order={selectedOrder} on_close={() => (selectedOrder = null)} />
{/if}
