<script lang="ts">
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { Column, Grid, Inline } from '@norbital-ai/ui/layout';
	import {
		Button,
		Dialog,
		Field,
		Icon,
		PdfPreview,
		RecordForm,
		type RecordView,
		Section
	} from '@norbital-ai/ui';
	import BesideEvidence from '../../../../lib/beside-evidence.svelte';
	import { buildPodReceiptHtml } from './pod-pdf.js';

	let { view, ctx }: { view: RecordView<'deliveries'>; ctx: PageContext } = $props();
	const t = ctx.t;
	const record = $derived(view.mode !== 'create' ? view.record : null);
	const onRoute = $derived(view.mode === 'create' && view.values.route_id != null);

	const routeMeta = $derived(
		record?.route_id == null
			? null
			: ctx.query({
					routes: {
						where: { id: { eq: record.route_id } },
						fields: ['route_number', 'vehicle_id', 'driver_id'],
						vehicle_id: { fields: ['registration_no'] },
						driver_id: { fields: ['full_name'] },
						limit: 1
					}
				})
	);

	/** The receipt as a PDF, once the route it went out on is known. */
	const receipt = $derived.by(() => {
		if (record === null || (routeMeta !== null && routeMeta.current === undefined)) return null;
		const route = routeMeta?.current?.routes.rows[0];
		return ctx.preview_pdf(
			{
				html: buildPodReceiptHtml({
					locale: ctx.locale,
					delivery_number: record.delivery_number,
					do_reference: record.do_reference,
					tracking_token: record.tracking_token,
					consignee_name: record.consignee_name,
					consignee_phone: record.consignee_phone,
					address: record.address,
					cargo_summary: record.cargo_summary,
					ordered_qty: record.ordered_qty,
					delivered_qty: record.delivered_qty,
					status: record.status,
					recipient_name: record.recipient_name,
					pod_signed: record.pod_signed,
					pod_captured_at: record.pod_captured_at,
					pod_distance_m: record.pod_distance_m,
					pod_verification_status: record.pod_verification_status,
					route_number: route?.route_number ?? null,
					vehicle_reg: route?.vehicle_id?.registration_no ?? null,
					driver_name: route?.driver_id?.full_name ?? null,
					notes: record.notes
				})
			},
			{ page: 'A4' }
		);
	});
	let showingReceipt = $state(false);

	/** A stop that has been made, or tried, opens on its proof. */
	const tried = $derived(
		record !== null &&
			(['delivered', 'partial', 'failed'].includes(record.status) ||
				(record.pod_photos?.length ?? 0) > 0)
	);
</script>

{#snippet stopSection()}
	<Section icon="lucide:package" first={!tried} name="stop" title={t('section.delivery_stop')}>
		<Grid minimum="compact">
			<Field {ctx} name="consignee_name" />
			<Field {ctx} name="consignee_phone" />
			<Field {ctx} name="do_reference" />
			<Field {ctx} name="ordered_qty" />
			<!-- the planner routes a stop and sets its place on the route -->
			{#if record !== null}
				<Field {ctx} name="route_id" />
			{/if}
			{#if record?.route_id != null || onRoute}
				<Field {ctx} name="stop_sequence" />
			{/if}
			{#if record !== null}
				<Field {ctx} name="status" />
				<Field {ctx} name="tracking_token" readonly />
			{/if}
			<Column span="all"><Field {ctx} name="address" /></Column>
			<!-- on a new stop, picking the point fills the address in -->
			<Column span="all">
				<Field {ctx} name="location" {...record === null ? { address: 'address' } : {}} />
			</Column>
			<Column span="all"><Field {ctx} name="cargo_summary" /></Column>
			<Column span="all"><Field {ctx} name="notes" /></Column>
		</Grid>
	</Section>
{/snippet}

{#snippet podSection()}
	{#if record !== null}
		<Section icon="lucide:stamp" first={tried} name="pod" title={t('section.delivery_pod')}>
			<Grid minimum="compact">
				<Field {ctx} name="pod_verification_status" />
				<Field {ctx} name="delivered_qty" />
				<Field {ctx} name="recipient_name" />
				<Field {ctx} name="pod_signed" />
				<Field {ctx} name="pod_captured_at" />
				<Field {ctx} name="failure_reason" />
				<Column span="all"><Field {ctx} name="pod_photos" /></Column>
				<Column span="all"><Field {ctx} name="pod_location" /></Column>
			</Grid>
			<Inline align="center" justify="end" gap="sm">
				{#if record.pod_distance_m != null}
					<span class="text-meta tabular-nums">
						{t('pod.gps_distance', { meters: record.pod_distance_m })}
					</span>
				{/if}
				<Button variant="outline" onclick={() => (showingReceipt = true)}>
					<Icon name="lucide:receipt-text" class="size-3.5" />
					{t('pod.receipt')}
				</Button>
			</Inline>
		</Section>
	{/if}
{/snippet}

<RecordForm {ctx} {view} subtitle={['consignee_name', 'status', 'pod_verification_status']}>
	<BesideEvidence
		{ctx}
		files={record?.pod_photos ?? []}
		labels={[t('section.delivery_pod'), t('pod.evidence_pane')]}
	>
		{#if tried}
			{@render podSection()}
			{@render stopSection()}
		{:else}
			{@render stopSection()}
			{@render podSection()}
		{/if}
	</BesideEvidence>
</RecordForm>

{#if record !== null}
	<Dialog.Root bind:open={showingReceipt}>
		<Dialog.Content class="max-w-3xl">
			<Dialog.Header><Dialog.Title>{t('pod.receipt')}</Dialog.Title></Dialog.Header>
			<PdfPreview
				source={receipt}
				title={t('pod.receipt')}
				filename={`${record.delivery_number}-POD.pdf`}
				height="70dvh"
			/>
		</Dialog.Content>
	</Dialog.Root>
{/if}
