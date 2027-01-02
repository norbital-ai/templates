<script lang="ts">
	import type { ModelPageContext, ModelRecordView, PageContext } from '@norbital-ai/fuselage/page';
	import { Dialog, PdfPreview, SegmentedControl } from '@norbital-ai/ui';
	import { Cluster, Stack } from '@norbital-ai/ui/layout';
	import { buildPodReceiptHtml } from './pod-pdf.js';

	let {
		ctx,
		record,
		open = $bindable()
	}: {
		ctx: ModelPageContext<'deliveries'>;
		record: Exclude<ModelRecordView<'deliveries'>, { mode: 'create' }>['record'];
		open: boolean;
	} = $props();
	const t: PageContext['t'] = (...args) => ctx.t(...args);

	let receiptLocale = $state<'en' | 'zh'>(ctx.locale.toLowerCase().startsWith('zh') ? 'zh' : 'en');

	const routeMeta = $derived(
		record.route_id == null
			? null
			: ctx.query.routes({
					name: 'default',
					where: { id: { eq: record.route_id } },
					limit: 1
				})
	);

	const receipt = $derived.by(() => {
		if (routeMeta !== null && routeMeta.current === undefined) return null;
		const route = routeMeta?.current?.rows[0];
		return ctx.preview_pdf(
			{
				html: buildPodReceiptHtml({
					locale: receiptLocale === 'zh' ? 'zh-CN' : ctx.locale,
					timeZone: ctx.ui.kinds.zone,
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
</script>

<Dialog.Root bind:open>
	<Dialog.Content class="max-w-3xl">
		<Dialog.Header>
			<Dialog.Title>{t('pod.receipt')}</Dialog.Title>
		</Dialog.Header>
		<Stack gap="sm">
			<Cluster align="center" justify="between" gap="sm">
				<span class="text-meta">{t('pod.receipt_language')}</span>
				<SegmentedControl
					label={t('pod.receipt_language')}
					options={[
						{ value: 'en', label: t('pod.receipt_lang_en') },
						{ value: 'zh', label: t('pod.receipt_lang_zh') }
					]}
					value={receiptLocale}
					on_change={(next) => (receiptLocale = next)}
				/>
			</Cluster>
			<PdfPreview
				source={receipt}
				title={t('pod.receipt')}
				filename={`${record.delivery_number}-POD.pdf`}
				height="70dvh"
			/>
		</Stack>
	</Dialog.Content>
</Dialog.Root>
