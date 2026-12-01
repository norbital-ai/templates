<script lang="ts">
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { run } from '@norbital-ai/ui/effect';
	import { Column, Grid, Inline } from '@norbital-ai/ui/layout';
	import {
		Alert,
		Badge,
		Button,
		Field,
		Icon,
		RecordForm,
		type RecordView,
		Section,
		Spinner,
		enum_text
	} from '@norbital-ai/ui';
	import { Effect } from 'effect';
	import { renderPodReceiptPdf } from '../../../../lib/pod-pdf.js';

	let { view, ctx }: { view: RecordView<'deliveries'>; ctx: PageContext } = $props();
	const t = ctx.t;
	const rawT = (key: string): string => {
		const words: { t(k: string): string } = ctx;
		return words.t(key);
	};
	const record = $derived(view.mode !== 'create' ? view.record : null);
	const hideRoute = $derived(view.mode === 'create' && view.values.route_id != null);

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

	let printing = $state(false);
	let printError = $state<string | null>(null);

	function downloadPodPdf(): void {
		if (!record) return;
		printing = true;
		printError = null;
		const route = routeMeta?.current?.routes.rows[0];
		const target = record;
		run(
			renderPodReceiptPdf(ctx, {
				delivery_number: target.delivery_number,
				do_reference: target.do_reference,
				tracking_token: target.tracking_token ?? '',
				consignee_name: target.consignee_name,
				consignee_phone: target.consignee_phone,
				address: target.address,
				cargo_summary: target.cargo_summary,
				ordered_qty: target.ordered_qty,
				delivered_qty: target.delivered_qty,
				status: target.status,
				recipient_name: target.recipient_name,
				pod_signed: target.pod_signed,
				pod_captured_at: target.pod_captured_at,
				pod_distance_m: target.pod_distance_m,
				pod_verification_status: target.pod_verification_status,
				route_number: route?.route_number ?? null,
				vehicle_reg: route?.vehicle_id?.registration_no ?? null,
				driver_name: route?.driver_id?.full_name ?? null,
				notes: target.notes
			}).pipe(
				Effect.tap((bytes) =>
					Effect.sync(() => {
						const url = URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' }));
						const link = Object.assign(document.createElement('a'), {
							href: url,
							download: `${target.delivery_number}-POD.pdf`
						});
						link.click();
						URL.revokeObjectURL(url);
					})
				),
				Effect.catch((err) =>
					Effect.sync(() => {
						printError = err instanceof Error ? err.message : t('pod.pdf_error');
					})
				),
				Effect.ensuring(
					Effect.sync(() => {
						printing = false;
					})
				)
			)
		);
	}
</script>

<RecordForm {ctx} {view} subtitle={['consignee_name', 'status', 'pod_verification_status']}>
	<Section icon="lucide:package" first name="stop" title={t('section.delivery_stop')}>
		<Grid minimum="card">
			{#if !hideRoute}
				<Field {ctx} name="route_id" />
			{/if}
			<Field {ctx} name="stop_sequence" />
			<Field {ctx} name="do_reference" />
			<Field {ctx} name="consignee_name" />
			<Field {ctx} name="consignee_phone" />
			{#if record !== null}
				<Field {ctx} name="status" />
				<Field {ctx} name="tracking_token" readonly />
			{/if}
			<Field {ctx} name="ordered_qty" />
			<Field {ctx} name="delivered_qty" />
			<Column span="all"><Field {ctx} name="address" /></Column>
			<Column span="all"><Field {ctx} name="cargo_summary" /></Column>
			<Column span="all"><Field {ctx} name="location" /></Column>
		</Grid>
	</Section>
	<Section icon="lucide:stamp" name="pod" title={t('section.delivery_pod')}>
		{#if record !== null}
			<Inline align="center" justify="between" gap="sm" class="mb-3">
				<Inline align="center" gap="xs">
					<Badge variant={record.pod_verification_status === 'verified' ? 'success' : 'warning'}>
						{enum_text(record.pod_verification_status, {
							t: rawT,
							model: 'deliveries',
							field: 'pod_verification_status'
						})}
					</Badge>
					{#if record.pod_distance_m != null}
						<span class="text-meta tabular-nums">
							{t('pod.gps_distance', { meters: record.pod_distance_m })}
						</span>
					{/if}
				</Inline>
				<Button variant="outline" disabled={printing} onclick={downloadPodPdf}>
					{#if printing}
						<Spinner />
					{:else}
						<Icon name="lucide:printer" class="size-3.5" />
					{/if}
					{t('pod.download_receipt')}
				</Button>
			</Inline>
			{#if printError}
				<Alert.Root variant="destructive" class="mb-3">
					<Alert.Title>{printError}</Alert.Title>
				</Alert.Root>
			{/if}
		{/if}
		<Grid minimum="card">
			<Field {ctx} name="recipient_name" />
			<Field {ctx} name="pod_signed" />
			<Field {ctx} name="pod_captured_at" />
			{#if record !== null}
				<Field {ctx} name="pod_verification_status" />
			{/if}
			<Field {ctx} name="failure_reason" />
			<Column span="all"><Field {ctx} name="pod_location" /></Column>
			<Column span="all"><Field {ctx} name="pod_photos" /></Column>
			<Column span="all"><Field {ctx} name="notes" /></Column>
		</Grid>
	</Section>
</RecordForm>
