<script lang="ts">
	import type { ModelPageContext, ModelRecordView } from '@norbital-ai/fuselage/page';
	import {
		Alert,
		Badge,
		ChildGrid,
		Form,
		RecordShell,
		Table,
		automation_outcome,
		type RecordAction,
		type RecordSection
	} from '@norbital-ai/ui';
	import { Stack } from '@norbital-ai/ui/layout';
	import SourceDocument from '../../../lib/SourceDocument.svelte';
	import UploadStart from '../../../lib/UploadStart.svelte';
	import type { Product } from '../../../service/products/+service.ts';
	import { invoiceFindings, poStatus } from '../../../service/purchasing/+service.ts';
	let {
		view,
		ctx
	}: { view: ModelRecordView<'purchase_order'>; ctx: ModelPageContext<'purchase_order'> } =
		$props();
	const t = ctx.t;
	const linkCtx = $derived(ctx.for('treasury'));
	const earmarkCtx = $derived(ctx.for('treasury', 'finance'));
	const drawdownCtx = $derived(ctx.for('treasury', 'finance', 'viewer'));
	const createCtx = $derived(ctx.for('purchasing'));
	const poDocCreateCtx = $derived(ctx.for('treasury', 'finance', 'purchasing'));

	const editSections: readonly RecordSection[] = [
		{
			name: 'order',
			icon: 'lucide:clipboard-list',
			title: t('app.sections.order'),
			fields: ['po_number', 'po_date', 'supplier', 'salesperson', 'currency', 'notes']
		},
		{
			name: 'delivery',
			icon: 'lucide:truck',
			title: t('app.sections.delivery'),
			fields: ['ship_to_country', 'payment_date', 'lc_requested', 'no_financing', 'is_cancelled']
		}
	];
	const createSections: readonly RecordSection[] = [
		...editSections,
		{
			name: 'items',
			icon: 'lucide:package',
			title: t('app.sections.items'),
			fields: ['lines']
		}
	];

	const record = $derived(view.mode === 'create' ? null : view.record);
	const read = $derived.by(() => {
		const id = record?.id;
		if (id === undefined) return null;
		return ctx.query.purchase_order({
			name: 'default',
			where: { id: { eq: id } },
			limit: 1,
			omit: ['documents']
		});
	});
	const po = $derived(read?.current?.rows[0]);
	const filed = $derived(
		record === null
			? null
			: ctx.query.po_document({
					name: 'row',
					where: { po: { eq: record.id } },
					order_by: { created_at: 'desc' },
					limit: 50
				})
	);
	const documents = $derived(filed?.current?.rows ?? []);
	const source = $derived(documents.find((one) => one.kind === 'purchase_order'));
	const status = $derived(po === undefined ? null : poStatus(po));
	const findings = $derived(
		po === undefined
			? []
			: po.invoices.flatMap((inv) =>
					invoiceFindings(
						inv,
						{ ...po, supplier: po.supplier?.id ?? null },
						inv.drawdown === null
							? null
							: {
									supplier: inv.drawdown.supplier,
									amount: inv.drawdown.amount,
									invoiced: inv.drawdown.invoiced_amount
								}
					).map((f) => ({ ...f, invoice: inv.invoice_number }))
				)
	);
	const uncovered = $derived(
		po !== undefined &&
			!po.is_cancelled &&
			!po.no_financing &&
			po.financings.every((f) => f.drawdown?.status === 'cancelled')
	);
	const recordActions = $derived.by<readonly RecordAction[]>(() => {
		if (earmarkCtx === null || !uncovered || record === null) return [];
		const poId = record.id;
		const writer = earmarkCtx;
		return [
			{
				key: 'earmark',
				icon: 'lucide:hand-coins',
				label: t('app.orders.earmark'),
				run: () => automation_outcome(writer.run('drawdown_earmark_po', { po: poId }))
			}
		];
	});
	const financings = $derived(
		(po?.financings ?? []).map((f) => ({
			drawdown_id: f.drawdown?.id ?? null,
			bank_reference: f.drawdown?.bank_reference ?? '—',
			product: f.drawdown?.product ?? null,
			status: f.drawdown?.status ?? null,
			lc_number: f.drawdown?.lc_number ?? null,
			due_date: f.drawdown?.due_date ?? null
		}))
	);
	type DrawdownStatus = 'earmarked' | 'applied' | 'active' | 'settled' | 'cancelled' | 'unclear';
</script>

{#snippet productCell({ value }: { value: Product | null | undefined })}
	{#if value == null}
		—
	{:else}
		<Badge variant="outline">{t(`models.drawdown.fields.product.${value}`)}</Badge>
	{/if}
{/snippet}

{#snippet statusCell({ value }: { value: DrawdownStatus | null | undefined })}
	{#if value == null}
		—
	{:else}
		<Badge variant={value === 'active' ? 'success' : value === 'cancelled' ? 'default' : 'outline'}>
			{t(`models.drawdown.fields.status.${value}`)}
		</Badge>
	{/if}
{/snippet}

{#snippet invoicesTab()}
	{#if record !== null}
		<Stack gap="md">
			<Stack gap="xs">
				{#if status !== null}
					<p class="text-label">{t(`app.orders.status_${status}`)}</p>
				{/if}
				{#if findings.length === 0}
					<p class="text-meta">{t('app.orders.matches')}</p>
				{/if}
				{#each findings as f, i (i)}
					<Alert.Root variant="warning">
						<Alert.Description>{f.invoice}: {t(f.key, f.values)}</Alert.Description>
					</Alert.Root>
				{/each}
			</Stack>
			<ChildGrid {ctx} of="purchase_order" id={record.id} relation="invoices" />
		</Stack>
	{/if}
{/snippet}

{#snippet paid()}
	<Stack gap="md">
		<Table
			{ctx}
			of={financings}
			controlled
			embedded
			columns={[
				{ field: 'bank_reference', label: t('app.orders.reference') },
				{ field: 'product', label: t('app.costs.product'), cell: productCell },
				{ field: 'status', label: t('app.orders.status'), cell: statusCell },
				{ field: 'lc_number', label: t('app.orders.lc_number') },
				{ field: 'due_date', label: t('app.orders.due'), kind: { kind: 'date' } }
			]}
			{...drawdownCtx !== null
				? {
						on_open: (row: (typeof financings)[number]) => {
							if (row.drawdown_id !== null) drawdownCtx.open('drawdown', row.drawdown_id);
						}
					}
				: {}}
		/>
		{#if record !== null && linkCtx !== null}
			<Form
				ctx={linkCtx}
				of="po_financing"
				mode="create"
				values={{ purchase_order: record.id }}
				fields={['drawdown']}
				submit={t('app.orders.link')}
			/>
		{/if}
	</Stack>
{/snippet}

{#snippet filing()}
	{#if record !== null}
		{@const order = record.id}
		<Table
			{ctx}
			of="po_document"
			where={{ po: { eq: order } }}
			order_by={{ created_at: 'desc' }}
			columns={['kind', 'file', 'created_at']}
			toolbar={{
				title: false,
				new:
					poDocCreateCtx !== null
						? () => poDocCreateCtx.open('po_document', 'new', { values: { po: order } })
						: false
			}}
		/>
	{/if}
{/snippet}

{#if record === null}
	{#if createCtx !== null}
		{@const creator = createCtx}
		<UploadStart
			ctx={creator}
			of="purchase_order"
			field="po_document.file"
			many={false}
			hint={t('app.orders.upload_hint')}
			values={view.mode === 'create' ? view.values : {}}
			sections={createSections}
			create={(start, files, opened) =>
				start.run(
					creator.create.purchase_order([
						{ documents: files.map((file) => ({ kind: 'purchase_order', file })) }
					]),
					{ then: opened }
				)}
		/>
	{/if}
{:else}
	<RecordShell
		{ctx}
		of="purchase_order"
		id={record.id}
		subtitle={['supplier', 'payment_date']}
		record_actions={recordActions}
		tabs={[
			{
				name: 'invoices',
				title: t('app.orders.invoices'),
				icon: 'lucide:receipt-text',
				...(findings.length > 0 ? { count: findings.length, tone: 'danger' as const } : {}),
				body: invoicesTab
			},
			{
				name: 'financing',
				title: t('app.orders.financing'),
				icon: 'lucide:landmark',
				body: paid,
				keep_alive: true
			},
			{
				name: 'documents',
				title: t('app.sections.evidence'),
				icon: 'lucide:paperclip',
				body: filing
			}
		]}
	>
		{#snippet children(shown)}
			{#if shown.mode !== 'create'}
				<SourceDocument
					{ctx}
					model="purchase_order"
					title={t('app.sections.order')}
					sources={documents.map((one) => ({
						id: one.id,
						name: one.file.name,
						body: one.file,
						printed: one.printed
					}))}
					reading={source?.read_status ?? null}
					again={view.mode !== 'create' && view.capabilities?.update.allowed === true
						? { model: 'purchase_order', id: shown.record.id }
						: null}
				>
					<Form
						{ctx}
						of="purchase_order"
						id={shown.record.id}
						record={shown.record}
						mode={shown.mode === 'view' ? 'view' : 'update'}
						sections={editSections}
					/>
					<ChildGrid {ctx} of="purchase_order" id={shown.record.id} relation="lines" />
				</SourceDocument>
			{/if}
		{/snippet}
	</RecordShell>
{/if}
