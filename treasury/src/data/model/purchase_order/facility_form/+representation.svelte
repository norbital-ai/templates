<script lang="ts">
	/**
	 * A facility form: starting one asks only for its attachments, which fill the form as they land; then its fields
	 * beside those attachments, with Download PDF pack and Read again in the footer.
	 */
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import {
		Button,
		ChildGrid,
		Form,
		Icon,
		RecordShell,
		RunStatus,
		use_act,
		type RecordSection,
		type RecordView
	} from '@norbital-ai/ui';
	import SourceDocument from '../../../../lib/SourceDocument.svelte';
	import UploadStart from '../../../../lib/UploadStart.svelte';
	import { readAgain } from '../../../../lib/reading.js';
	let { view, ctx }: { view: RecordView<'facility_form'>; ctx: PageContext } = $props();
	const t = ctx.t;
	const act = use_act(ctx);
	const canReread = $derived(
		(ctx.actor?.kind === 'member' && ctx.actor.admin) ||
			ctx.policies.includes('purchasing') ||
			ctx.policies.includes('treasury')
	);
	const sections: readonly RecordSection[] = [
		{
			name: 'request',
			icon: 'lucide:file-pen-line',
			title: t('app.sections.request'),
			fields: [
				'purchase_order',
				'po_number',
				'po_date',
				'vendor',
				'buyer',
				'requested_by',
				'facility_required',
				'currency',
				'amount',
				'pay_by_date',
				'customer_po_number'
			]
		},
		{
			name: 'shipment',
			icon: 'lucide:ship',
			title: t('app.sections.shipment'),
			fields: [
				'ship_date',
				'shipping_terms',
				'latest_shipment_date',
				'shipment_from',
				'shipment_to',
				'freight',
				'partial_shipment',
				'transhipment',
				'expected_arrival'
			]
		},
		{
			name: 'credit',
			icon: 'lucide:credit-card',
			title: t('app.sections.credit'),
			fields: ['payment_terms', 'lc_expiry_date', 'documents_presentation_days']
		},
		{
			name: 'planning',
			icon: 'lucide:calendar-clock',
			title: t('app.sections.planning'),
			fields: ['purpose', 'product_description', 'intended_period_of_sales', 'projected_sales'],
			default_open: false
		},
		{
			name: 'notes',
			icon: 'lucide:notebook-pen',
			title: t('app.sections.notes'),
			fields: ['remarks', 'read_status', 'read_note'],
			default_open: false
		}
	];

	const record = $derived(view.mode === 'create' ? null : view.record);
	const attached = $derived(
		record === null
			? null
			: ctx.query({
					facility_attachment: {
						where: { form: { eq: record.id } },
						fields: ['title', 'file', 'printed'],
						order_by: { created_at: 'desc' },
						limit: 50
					}
				})
	);
	const attachments = $derived(attached?.current?.facility_attachment.rows ?? []);
	let packRun = $state<string | null>(null);
	const downloadPack = () => {
		if (record === null) return;
		const handle = ctx.run('facility_form_pack', { form: [record.id] });
		packRun = handle.id;
		act.run(handle);
	};
	const again = () => {
		if (record === null) return;
		readAgain(ctx, act, { model: 'facility_form', id: record.id });
	};
</script>

{#snippet actions()}
	{#if record !== null && view.mode !== 'create'}
		{#if canReread && record.read_status !== 'failed'}
			<Button variant="outline" disabled={act.pending} onclick={again}>
				<Icon name="lucide:refresh-cw" class="size-4" />
				{t('app.reading.again')}
			</Button>
		{/if}
		<Button variant="brand" disabled={act.pending} onclick={downloadPack}>
			<Icon name="lucide:file-down" class="size-4" />
			{t('app.forms.pack')}
		</Button>
		{#if packRun}
			<RunStatus {ctx} automation="facility_form_pack" run={packRun} download />
		{/if}
	{/if}
{/snippet}

{#if record === null}
	<UploadStart
		{ctx}
		of="facility_form"
		field="facility_attachment.file"
		many
		hint={t('app.forms.upload_hint')}
		values={view.mode === 'create' ? view.values : {}}
		{sections}
		create={(start, files, opened) =>
			start.run(
				ctx.act({ 'facility_form.create': [{ attachments: files.map((file) => ({ file })) }] }),
				{ then: opened }
			)}
	/>
{:else}
	<RecordShell
		{ctx}
		of="facility_form"
		id={record.id}
		subtitle={['vendor', 'pay_by_date']}
		footer_actions={actions}
		{...record.read_status === 'failed' || record.read_note === null
			? {}
			: { hint: record.read_note }}
	>
		{#snippet children(shown)}
			{#if shown.mode !== 'create'}
				<SourceDocument
					{ctx}
					model="facility_form"
					title={t('app.sections.request')}
					sources={attachments.map((one) => ({
						id: one.id,
						name: one.title ?? one.file.name,
						body: one.file,
						printed: one.printed
					}))}
					reading={attachments.length > 0 ? shown.record.read_status : null}
					again={canReread ? { model: 'facility_form', id: shown.record.id } : null}
				>
					<Form
						{ctx}
						of="facility_form"
						id={shown.record.id}
						record={shown.record}
						mode={shown.mode === 'view' ? 'view' : 'update'}
						{sections}
					/>
					<ChildGrid {ctx} of="facility_form" id={shown.record.id} relation="attachments" />
				</SourceDocument>
			{/if}
		{/snippet}
	</RecordShell>
{/if}
