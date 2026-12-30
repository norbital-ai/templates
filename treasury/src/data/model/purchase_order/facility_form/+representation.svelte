<script lang="ts">
	import type { ModelPageContext, ModelRecordView } from '@norbital-ai/fuselage/page';
	import {
		ChildGrid,
		Form,
		RecordShell,
		RunStatus,
		Sheet,
		use_act,
		type RecordAction,
		type RecordSection
	} from '@norbital-ai/ui';
	import SourceDocument from '../../../../lib/SourceDocument.svelte';
	import UploadStart from '../../../../lib/UploadStart.svelte';
	import { decodeNotes } from '../../../../service/notes/+service.ts';
	import { readAgain } from '../../../../lib/reading.js';
	let {
		view,
		ctx
	}: { view: ModelRecordView<'facility_form'>; ctx: ModelPageContext<'facility_form'> } = $props();
	const t = ctx.t;
	const act = use_act(ctx);
	const rereadCtx = $derived(ctx.for('treasury', 'purchasing'));
	const packCtx = $derived(ctx.for('treasury', 'finance', 'purchasing', 'viewer'));
	const createCtx = $derived(ctx.for('purchasing'));
	const record = $derived(view.mode === 'create' ? null : view.record);
	const showCredit = $derived(
		record === null ||
			record.facility_required === 'lc' ||
			record.payment_terms !== null ||
			record.lc_expiry_date !== null ||
			record.documents_presentation_days !== null
	);
	const sections = $derived<readonly RecordSection[]>([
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
		...(showCredit
			? [
					{
						name: 'credit',
						icon: 'lucide:credit-card',
						title: t('app.sections.credit'),
						fields: ['payment_terms', 'lc_expiry_date', 'documents_presentation_days']
					}
				]
			: []),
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
			fields: ['remarks'],
			default_open: false
		}
	]);
	const editableFields = $derived(
		showCredit
			? ([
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
					'customer_po_number',
					'ship_date',
					'shipping_terms',
					'latest_shipment_date',
					'shipment_from',
					'shipment_to',
					'freight',
					'partial_shipment',
					'transhipment',
					'expected_arrival',
					'payment_terms',
					'lc_expiry_date',
					'documents_presentation_days',
					'purpose',
					'product_description',
					'intended_period_of_sales',
					'projected_sales',
					'remarks'
				] as const)
			: ([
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
					'customer_po_number',
					'ship_date',
					'shipping_terms',
					'latest_shipment_date',
					'shipment_from',
					'shipment_to',
					'freight',
					'partial_shipment',
					'transhipment',
					'expected_arrival',
					'purpose',
					'product_description',
					'intended_period_of_sales',
					'projected_sales',
					'remarks'
				] as const)
	);

	const attached = $derived(
		record === null
			? null
			: ctx.query.facility_attachment({
					name: 'row',
					where: { form: { eq: record.id } },
					order_by: { created_at: 'desc' },
					limit: 50
				})
	);
	const attachments = $derived(attached?.current?.rows ?? []);
	const readHint = $derived(decodeNotes(record?.read_note, t).join(' · '));
	let packRun = $state<string | null>(null);
	const downloadPack = () => {
		if (record === null || packCtx === null) return;
		const locale = ctx.locale.toLowerCase().startsWith('zh') ? ('zh' as const) : ('en' as const);
		const handle = packCtx.run('facility_form_pack', { form: [record.id], locale });
		packRun = handle.id;
		act.run(handle);
	};
	const again = () => {
		if (record === null || rereadCtx === null) return;
		readAgain(rereadCtx, act, { model: 'facility_form', id: record.id });
	};
	const recordActions = $derived.by<readonly RecordAction[]>(() => {
		if (record === null || view.mode === 'create') return [];
		const items: RecordAction[] = [];
		if (rereadCtx !== null && record.read_status !== 'failed') {
			items.push({
				key: 'read_again',
				icon: 'lucide:refresh-cw',
				label: t('app.reading.again'),
				disabled: act.pending,
				run: again
			});
		}
		if (packCtx !== null) {
			items.push({
				key: 'download_pack',
				icon: 'lucide:file-down',
				label: t('app.forms.pack'),
				group: 'documents',
				disabled: act.pending,
				run: downloadPack
			});
		}
		return items;
	});
</script>

{#snippet attachmentsTab()}
	{#if record !== null}
		<ChildGrid {ctx} of="facility_form" id={record.id} relation="attachments" />
	{/if}
{/snippet}

{#if record === null}
	{#if createCtx !== null}
		{@const creator = createCtx}
		<UploadStart
			ctx={creator}
			of="facility_form"
			field="facility_attachment.file"
			many
			hint={t('app.forms.upload_hint')}
			values={view.mode === 'create' ? view.values : {}}
			{sections}
			create={(start, files, opened) =>
				start.run(
					creator.create.facility_form([{ attachments: files.map((file) => ({ file })) }]),
					{
						then: opened
					}
				)}
		/>
	{/if}
{:else}
	<RecordShell
		{ctx}
		of="facility_form"
		id={record.id}
		subtitle={['vendor', 'pay_by_date', 'read_status']}
		record_actions={recordActions}
		{...record.read_status === 'failed' || readHint === '' ? {} : { hint: readHint }}
		tabs={[
			{
				name: 'attachments',
				title: t('models.facility_form.fields.attachments'),
				icon: 'lucide:paperclip',
				...(attachments.length > 0 ? { count: attachments.length } : {}),
				body: attachmentsTab
			}
		]}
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
					again={rereadCtx !== null ? { model: 'facility_form', id: shown.record.id } : null}
				>
					<Form
						{ctx}
						of="facility_form"
						id={shown.record.id}
						record={shown.record}
						mode={shown.mode === 'view' ? 'view' : 'update'}
						fields={editableFields}
						{sections}
					/>
				</SourceDocument>
			{/if}
		{/snippet}
	</RecordShell>
	<Sheet
		open={packRun !== null}
		on_open_change={(o) => !o && (packRun = null)}
		title={t('app.forms.pack')}
	>
		{#if packRun !== null}
			<RunStatus {ctx} automation="facility_form_pack" run={packRun} download />
		{/if}
	</Sheet>
{/if}
