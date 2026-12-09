<script lang="ts">
	/**
	 * A purchase order: started from its PO PDF (filed first, it fills the rest), then its fields, items and invoices
	 * beside its documents, where it stands against its invoices, every difference an invoice shows against it, and the
	 * lines that pay it. Treasury links a line here.
	 */
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import {
		Alert,
		Button,
		ChildGrid,
		Form,
		RecordShell,
		Table,
		open_record,
		use_act,
		type RecordSection,
		type RecordView
	} from '@norbital-ai/ui';
	import { Stack } from '@norbital-ai/ui/layout';
	import SourceDocument from '../../../lib/SourceDocument.svelte';
	import UploadStart from '../../../lib/UploadStart.svelte';
	import { invoiceFindings, poStatus } from '../../../lib/purchasing.js';
	let { view, ctx }: { view: RecordView<'purchase_order'>; ctx: PageContext } = $props();
	const t = ctx.t;
	const sections: readonly RecordSection[] = [
		{
			name: 'order',
			icon: 'lucide:clipboard-list',
			title: t('app.sections.order'),
			fields: ['po_number', 'po_date', 'supplier', 'salesperson', 'currency', 'notes']
		},
		{
			name: 'items',
			icon: 'lucide:package',
			title: t('app.sections.items'),
			fields: ['ship_to_country', 'payment_date', 'lc_requested', 'no_financing', 'is_cancelled']
		}
	];

	const record = $derived(view.mode === 'create' ? null : view.record);
	const read = $derived.by(() => {
		const id = record?.id;
		if (id === undefined) return null;
		return ctx.query({
			purchase_order: {
				where: { id: { eq: id } },
				fields: ['currency', 'supplier', 'is_cancelled', 'no_financing'],
				lines: { fields: ['item', 'quantity', 'amount', 'invoiced_quantity'] },
				invoices: {
					fields: ['invoice_number', 'currency', 'amount', 'drawdown'],
					lines: { fields: ['po_line', 'quantity', 'amount'] },
					drawdown: { fields: ['supplier', 'amount', 'invoiced_amount'] }
				},
				financings: {
					fields: ['drawdown'],
					drawdown: { fields: ['bank_reference', 'product', 'status', 'lc_number', 'due_date'] }
				},
				limit: 1
			}
		});
	});
	const po = $derived(read?.current?.purchase_order.rows[0]);
	const filed = $derived(
		record === null
			? null
			: ctx.query({
					po_document: {
						where: { po: { eq: record.id } },
						fields: ['kind', 'file', 'read_status', 'printed'],
						order_by: { created_at: 'desc' },
						limit: 50
					}
				})
	);
	const documents = $derived(filed?.current?.po_document.rows ?? []);
	/** The PO itself: the newest one filed is what the order was read from. */
	const source = $derived(documents.find((one) => one.kind === 'purchase_order'));
	const status = $derived(po === undefined ? null : poStatus(po));
	const findings = $derived(
		po === undefined
			? []
			: po.invoices.flatMap((inv) =>
					invoiceFindings(
						inv,
						po,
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
	// an open order no live line covers waits for Treasury's earmark
	const uncovered = $derived(
		po !== undefined &&
			!po.is_cancelled &&
			!po.no_financing &&
			po.financings.every((f) => f.drawdown?.status === 'cancelled')
	);
	const act = use_act(ctx);
	const earmark = () => {
		if (record !== null) act.run(ctx.run('drawdown_earmark_po', { po: record.id }));
	};
	const financings = $derived(
		(po?.financings ?? []).map((f) => ({
			bank_reference: f.drawdown?.bank_reference ?? '—',
			product: f.drawdown?.product ?? null,
			status: f.drawdown?.status ?? null,
			lc_number: f.drawdown?.lc_number ?? null,
			due_date: f.drawdown?.due_date ?? null
		}))
	);
</script>

{#snippet next()}
	{#if uncovered}<Button variant="outline" disabled={act.pending} onclick={earmark}>
			{t('app.orders.earmark')}
		</Button>{/if}
{/snippet}

{#snippet checks()}
	<Stack gap="sm">
		{#if status !== null}<p class="text-label">
				{t(`app.orders.status_${status}`)}
			</p>{/if}
		{#if findings.length === 0}
			<p class="text-meta">{t('app.orders.matches')}</p>
		{/if}
		{#each findings as f, i (i)}
			<Alert.Root variant="warning">
				<Alert.Description>{f.invoice}: {t(f.key, f.values)}</Alert.Description>
			</Alert.Root>
		{/each}
	</Stack>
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
				{ field: 'product', label: t('app.costs.product') },
				{ field: 'status', label: t('app.orders.status') },
				{ field: 'lc_number', label: t('app.orders.lc_number') },
				{ field: 'due_date', label: t('app.orders.due'), kind: { kind: 'date' } }
			]}
		/>
		{#if record !== null}
			<Form
				{ctx}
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
				new: () => open_record('po_document', 'new', { values: { po: order } })
			}}
		/>
	{/if}
{/snippet}

{#if record === null}
	<UploadStart
		{ctx}
		of="purchase_order"
		field="po_document.file"
		many={false}
		hint={t('app.orders.upload_hint')}
		values={view.mode === 'create' ? view.values : {}}
		{sections}
		create={(start, files, opened) =>
			start.run(
				ctx.act({
					'purchase_order.create': [
						{ documents: files.map((file) => ({ kind: 'purchase_order', file })) }
					]
				}),
				{ then: opened }
			)}
	/>
{:else}
	<RecordShell
		{ctx}
		of="purchase_order"
		id={record.id}
		subtitle={['supplier', 'payment_date']}
		footer_actions={next}
		tabs={[
			{ name: 'checks', title: t('app.orders.checks'), icon: 'lucide:list-checks', body: checks },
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
						{sections}
					/>
					<ChildGrid {ctx} of="purchase_order" id={shown.record.id} relation="lines" />
					<ChildGrid {ctx} of="purchase_order" id={shown.record.id} relation="invoices" />
				</SourceDocument>
			{/if}
		{/snippet}
	</RecordShell>
{/if}
