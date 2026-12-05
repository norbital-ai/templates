<script lang="ts">
	import type { CustomFieldView } from '@norbital-ai/fuselage';
	import type { PageContext } from '@norbital-ai/fuselage/page';
	import { Badge, type UiContext } from '@norbital-ai/ui';
	import { Cluster } from '@norbital-ai/ui/layout';

	let {
		ctx,
		view
	}: {
		ctx: UiContext & Partial<Pick<PageContext, 't'>>;
		view: CustomFieldView<'vehicle_log_details'>;
	} = $props();

	const t = (key: Parameters<PageContext['t']>[0], values?: Record<string, string | number>) =>
		ctx.t ? ctx.t(key, values) : key;
	const d = $derived(view.value ?? null);

	const parts = $derived.by(() => {
		const list: string[] = [];
		if (!d) return list;
		switch (d.kind) {
			case 'inspection':
				if (d.inspection_result) {
					list.push(
						d.inspection_result === 'critical_defect'
							? t('log_details.result_critical')
							: d.inspection_result === 'minor_defect'
								? t('log_details.result_minor')
								: t('log_details.result_pass')
					);
				}
				break;
			case 'maintenance':
				if (d.service_type) {
					list.push(
						d.service_type === 'preventive'
							? t('log_details.service_preventive')
							: d.service_type === 'corrective'
								? t('log_details.service_corrective')
								: d.service_type === 'tyre'
									? t('log_details.service_tyre')
									: d.service_type === 'body'
										? t('log_details.service_body')
										: t('log_details.service_statutory')
					);
				}
				if (d.vendor_name) list.push(d.vendor_name);
				break;
			case 'fuel':
				if (d.fuel_liters != null) list.push(`${d.fuel_liters} L`);
				if (d.km_per_liter != null) list.push(`${d.km_per_liter} km/L`);
				if (d.station_name) list.push(d.station_name);
				break;
			case 'incident':
				if (d.incident_type) {
					list.push(
						d.incident_type === 'traffic_summons'
							? t('log_details.incident_summons')
							: d.incident_type === 'accident'
								? t('log_details.incident_accident')
								: d.incident_type === 'breakdown'
									? t('log_details.incident_breakdown')
									: t('log_details.incident_cargo')
					);
				}
				if (d.reference_no) list.push(d.reference_no);
				break;
		}
		return list;
	});
</script>

{#if parts.length === 0}
	<span class="text-meta">—</span>
{:else if view.mode === 'show' && view.dense === true}
	<span class="text-label">{parts.join(' · ')}</span>
{:else}
	<Cluster align="center" gap="xs">
		{#each parts as item (item)}
			<Badge variant="outline">{item}</Badge>
		{/each}
	</Cluster>
{/if}
