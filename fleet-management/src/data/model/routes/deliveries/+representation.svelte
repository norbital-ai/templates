<script lang="ts">
	import type { ModelPageContext, ModelRecordView, PageContext } from '@norbital-ai/fuselage/page';
	import { Cluster, Column, Grid } from '@norbital-ai/ui/layout';
	import { Button, Field, Icon, RecordForm, Section, use_act } from '@norbital-ai/ui';
	import { Effect } from 'effect';
	import BesideEvidence from '../../../../lib/beside-evidence.svelte';

	let { view, ctx }: { view: ModelRecordView<'deliveries'>; ctx: ModelPageContext<'deliveries'> } =
		$props();
	const t: PageContext['t'] = (...args) => ctx.t(...args);
	const record = $derived(view.mode !== 'create' ? view.record : null);
	const onRoute = $derived(view.mode === 'create' && view.values.route_id != null);
	const opsCtx = $derived(ctx.for('fleet_operations', 'fleet_configuration'));
	const action = use_act(ctx);

	let showingReceipt = $state(false);

	function verifyPod(): void {
		if (record === null || opsCtx === null) return;
		action.run(
			opsCtx.update.deliveries([
				{
					target: { id: record.id, revision: record.revision },
					set: { pod_verification_status: 'verified' }
				}
			])
		);
	}

	function requeueFailed(): void {
		if (record === null || opsCtx === null) return;
		const writer = opsCtx;
		action.run(
			Effect.gen(function* () {
				const alerts = yield* writer.query.fleet_alerts({
					name: 'row',
					where: {
						delivery_id: { eq: record.id },
						status: { in: ['open', 'acknowledged'] }
					},
					limit: 50,
					omit: ['summary', 'resolution_notes']
				});
				return yield* writer.transaction([
					writer.update.deliveries([
						{
							target: { id: record.id, revision: record.revision },
							set: { status: 'pending', route_id: null }
						}
					]),
					...(alerts.rows.length > 0
						? [
								writer.update.fleet_alerts(
									alerts.rows.map((alert) => ({
										target: alert,
										set: {
											status: 'resolved' as const,
											resolution_notes: t('board.requeued_note')
										}
									}))
								)
							]
						: [])
				]);
			}),
			{ saved: t('board.requeued_note') }
		);
	}
</script>

{#snippet deliveryActions()}
	{#if record !== null}
		<Cluster gap="xs" align="center">
			{#if opsCtx !== null && record.status === 'failed'}
				<Button variant="brand" disabled={action.pending} onclick={requeueFailed}>
					<Icon name="lucide:rotate-ccw" class="size-3.5" />
					{t('board.requeue_stop')}
				</Button>
			{:else if opsCtx !== null && record.status === 'delivered' && record.pod_verification_status !== 'verified'}
				<Button variant="brand" disabled={action.pending} onclick={verifyPod}>
					<Icon name="lucide:badge-check" class="size-3.5" />
					{t('pod.action_verify')}
				</Button>
			{/if}
			<Button variant="outline" onclick={() => (showingReceipt = true)}>
				<Icon name="lucide:receipt-text" class="size-3.5" />
				{t('pod.receipt')}
			</Button>
		</Cluster>
	{/if}
{/snippet}

{#snippet stopFields()}
	<Grid minimum="compact">
		<Field {ctx} name="consignee_name" />
		<Field {ctx} name="consignee_phone" />
		<Field {ctx} name="do_reference" />
		<Field {ctx} name="ordered_qty" />
		{#if record !== null}
			<Field {ctx} name="route_id" />
		{/if}
		{#if record?.route_id != null || onRoute}
			<Field {ctx} name="stop_sequence" />
		{/if}
		{#if record !== null}
			<Field {ctx} name="status" />
			{#if record.eta_minutes != null}
				<Field {ctx} name="eta_minutes" readonly />
			{/if}
			{#if record.arrived_at != null}
				<Field {ctx} name="arrived_at" readonly />
			{/if}
			<Field {ctx} name="tracking_token" readonly />
		{/if}
		<Column span="all"><Field {ctx} name="address" /></Column>
		<Column span="all">
			<Field {ctx} name="location" {...record === null ? { address: 'address' } : {}} />
		</Column>
		<Column span="all"><Field {ctx} name="cargo_summary" /></Column>
		<Column span="all"><Field {ctx} name="notes" /></Column>
	</Grid>
{/snippet}

{#snippet podFields()}
	{#if record !== null}
		<Grid minimum="compact">
			<Field {ctx} name="pod_verification_status" />
			<Field {ctx} name="delivered_qty" />
			<Field {ctx} name="recipient_name" />
			<Field {ctx} name="pod_signed" />
			<Field {ctx} name="pod_captured_at" />
			{#if record.pod_distance_m != null}
				<Field {ctx} name="pod_distance_m" readonly />
			{/if}
			{#if record.pod_photo_sha256 != null}
				<Field {ctx} name="pod_photo_sha256" readonly />
			{/if}
			<Field {ctx} name="failure_reason" />
			<Column span="all"><Field {ctx} name="pod_photos" /></Column>
			<Column span="all"><Field {ctx} name="pod_location" /></Column>
		</Grid>
	{/if}
{/snippet}

<RecordForm
	{ctx}
	{view}
	subtitle={['consignee_name', 'status', 'pod_verification_status']}
	actions={deliveryActions}
>
	<BesideEvidence
		{ctx}
		files={record?.pod_photos ?? []}
		labels={[t('section.delivery_stop'), t('pod.evidence_pane')]}
	>
		{#if record !== null && opsCtx === null}
			<Section icon="lucide:stamp" first name="pod" title={t('section.delivery_pod')}>
				{@render podFields()}
			</Section>
			<Section
				icon="lucide:package"
				name="stop"
				title={t('section.delivery_stop')}
				default_open={false}
				summary={[record.consignee_name, record.address].filter(Boolean).join(' · ')}
			>
				{@render stopFields()}
			</Section>
		{:else}
			<Section icon="lucide:package" first name="stop" title={t('section.delivery_stop')}>
				{@render stopFields()}
			</Section>
			{#if record !== null}
				<Section icon="lucide:stamp" name="pod" title={t('section.delivery_pod')}>
					{@render podFields()}
				</Section>
			{/if}
		{/if}
	</BesideEvidence>
</RecordForm>

{#if record !== null && showingReceipt}
	{#await import('./pod-receipt-dialog.svelte') then { default: PodReceiptDialog }}
		<PodReceiptDialog {ctx} {record} bind:open={showingReceipt} />
	{/await}
{/if}
